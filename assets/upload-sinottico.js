(() => {
  'use strict';
  const REPO = 'wincklers85/CalcolatoreAWP';
  const API = 'https://api.github.com/repos/' + REPO;
  const MANIFEST = 'Dati/manifest.json';
  const BRANCH = 'main';
  const $ = id => document.getElementById(id);
  const el = {file:$('file'), drop:$('drop'), date:$('date'), time:$('time'), token:$('token'), name:$('filename'), validation:$('validation'), form:$('uploadForm'), submit:$('submit'), progress:$('progress'), status:$('status'), latest:$('latest'), count:$('count'), link:$('commitLink')};
  let selected = null, validated = false, busy = false, checking = 0;
  let latestKnown = '';
  try {
    const theme = localStorage.getItem('awp_theme');
    if (['theme-light','theme-dark','theme-blue','theme-contrast'].includes(theme)) document.body.classList.add(theme);
  } catch (_) {}

  function romeNow() {
    const fields = Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(p=>[p.type,p.value]));
    return {date:fields.year+'-'+fields.month+'-'+fields.day,time:fields.hour+':'+fields.minute};
  }
  function validDateTime(date,time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return false;
    const d = new Date(date+'T00:00:00Z');
    return !isNaN(d.getTime()) && d.toISOString().slice(0,10)===date;
  }
  function targetName(date,time) {
    if (!validDateTime(date,time)) throw new Error('Data o ora non valida.');
    return 'Sinottico-'+date+'-'+time.replace(':','')+'.xlsx';
  }
  function nameDate(name) {
    const m=/^Sinottico-?(\d{4}-\d{2}-\d{2})[-_](\d{2}):?(\d{2})\.xlsx$/i.exec(name);
    if (!m) return null;
    const time=m[2]+':'+m[3];
    return validDateTime(m[1],time) ? {date:m[1],time} : null;
  }
  function stamp(name) {
    const p=nameDate(name);
    return p?p.date+'T'+p.time:null;
  }
  function insertManifest(manifest, name) {
    if (!manifest || !Array.isArray(manifest.sinottici) || !manifest.sinottici.every(v=>typeof v==='string')) throw new Error('Manifest non valido: nessuna modifica eseguita.');
    const items = manifest.sinottici.slice();
    if (items.some(v=>v.toLowerCase()===name.toLowerCase())) throw new Error('Un sinottico con questo nome è già nel manifest. Scegli un altro orario.');
    // Preserve all historical names and ordering. An older import must not replace the current dashboard.
    const ts=stamp(name), last=stamp(items[items.length-1]||'');
    if (last && ts<last) {
      const index=items.findIndex(v=>{const s=stamp(v);return s && s>ts;});
      items.splice(index<0?items.length-1:index,0,name);
    } else items.push(name);
    return {...manifest,sinottici:items};
  }
  function base64(bytes) {
    let binary='';
    for(let i=0;i<bytes.length;i+=0x4000) binary+=String.fromCharCode(...bytes.subarray(i,i+0x4000));
    return btoa(binary);
  }
  function fromBase64(s) {
    return new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s+/g,'')), c=>c.charCodeAt(0)));
  }
  function status(msg,kind='') {
    el.status.textContent=msg; el.status.className=kind;
  }
  function lock(value) {
    busy=value;
    [el.file,el.date,el.time,el.token].forEach(e=>e.disabled=value);
    sync();
  }
  function sync() {
    try {el.name.textContent=targetName(el.date.value,el.time.value);}
    catch(_) {el.name.textContent='Data e ora da correggere';}
    el.submit.disabled=busy||!validated||!selected||!el.token.value.trim()||!validDateTime(el.date.value,el.time.value);
  }
  function setDate(d) {el.date.value=d.date;el.time.value=d.time;sync();}
  function showManifest(m) {
    if(!Array.isArray(m.sinottici)) throw new Error('Manifest non valido');
    latestKnown=m.sinottici[m.sinottici.length-1]||'';
    el.latest.textContent=latestKnown||'Archivio vuoto';
    el.count.textContent=m.sinottici.length+' sinottici presenti nell’archivio.';
  }
  async function loadLatest() {
    try {
      const res=await fetch('./Dati/manifest.json?ts='+Date.now(),{cache:'no-store'});
      if(!res.ok) throw new Error();
      showManifest(await res.json());
    } catch(_) {
      el.latest.textContent='Impossibile leggere il manifest pubblico.';
      el.count.textContent='Puoi comunque tentare il caricamento: il manifest verrà letto direttamente da GitHub.';
    }
  }
  async function selectFile(file) {
    const check=++checking;
    selected=null;validated=false;sync();el.link.hidden=true;status('');
    if(!file){el.validation.textContent='Nessun file selezionato.';return;}
    el.validation.textContent='Verifica del file…';
    setDate(nameDate(file.name)||romeNow());
    try {
      if(!/\.xlsx$/i.test(file.name)) throw new Error('Seleziona un file con estensione .xlsx.');
      if(file.size<4 || file.size>10*1024*1024) throw new Error('Il file deve essere un Excel valido e non superare 10 MB.');
      const buffer=await file.arrayBuffer();
      const bytes=new Uint8Array(buffer);
      if(bytes[0]!==0x50||bytes[1]!==0x4b||bytes[2]!==3||bytes[3]!==4) throw new Error('Il file non è un XLSX valido.');
      if(!window.XLSX || !XLSX.read || !XLSX.utils) throw new Error('Libreria Excel non disponibile: ricarica la pagina.');
      const book=XLSX.read(buffer,{type:'array'});
      let best=[];
      for(const sheet of book.SheetNames) {
        const rows=XLSX.utils.sheet_to_json(book.Sheets[sheet],{defval:null});
        if(rows.length>best.length) best=rows;
      }
      const keys=best.length?Object.keys(best[0]):[];
      if(!best.length||!keys.some(k=>k.toUpperCase().replace(/[^A-Z0-9]/g,'')==='CODEID'||/COD(ICE)?ID|SERIALE|MATRICOLA|AWP/i.test(k))) throw new Error('Il file non sembra un sinottico AWP: manca una colonna identificativa delle macchine.');
      if(check!==checking)return;
      selected={file,bytes};validated=true;
      el.validation.textContent='File verificato: '+file.name+' · '+best.length+' righe · '+Math.round(file.size/1024)+' KB';
    } catch(e) {
      if(check!==checking)return;
      el.validation.textContent='File non accettato.';status(e.message,'error');
    }
    sync();
  }
  function createApi(token, fetcher=fetch) {
    return async function api(path,method='GET',body,allow404=false) {
      let response;
      try {
        response=await fetcher(API+path,{method,headers:{'Accept':'application/vnd.github+json','Authorization':'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
      } catch(_) {throw new Error('Connessione a GitHub non riuscita. Controlla la rete e riprova.');}
      if(allow404&&response.status===404)return null;
      if(!response.ok) {
        const msg=({401:'Token scaduto o non valido.',403:'Permessi insufficienti o limite GitHub raggiunto. Controlla Contents: Read and write.',404:'Repository, branch o file non trovato.',409:'Conflitto: il repository è stato aggiornato da un altro utente. Riprova.',422:'GitHub ha rifiutato la modifica. Verifica eventuali conflitti o regole del branch.',429:'Limite temporaneo delle richieste GitHub.'})[response.status]||'Errore GitHub ('+response.status+').';
        throw new Error(msg);
      }
      return response.json();
    };
  }
  async function publish(api,name,bytes,onStep=()=>{}) {
    onStep(1,'Lettura della versione corrente su GitHub…');
    const ref=await api('/git/ref/heads/'+BRANCH);
    const parent=ref.object.sha;
    const head=await api('/git/commits/'+parent);
    const current=await api('/contents/'+MANIFEST+'?ref='+encodeURIComponent(parent));
    const data=JSON.parse(fromBase64(current.content));
    const next=insertManifest(data,name);
    const existing=await api('/contents/Dati/'+encodeURIComponent(name)+'?ref='+encodeURIComponent(parent),'GET',undefined,true);
    if(existing) throw new Error('Il file esiste già in Dati/. Nessun file verrà sovrascritto.');
    onStep(2,'Caricamento Excel e preparazione del manifest…');
    const blob=await api('/git/blobs','POST',{encoding:'base64',content:base64(bytes)});
    const manifestBlob=await api('/git/blobs','POST',{encoding:'utf-8',content:JSON.stringify(next,null,2)+'\n'});
    onStep(3,'Preparazione del commit unico…');
    const tree=await api('/git/trees','POST',{base_tree:head.tree.sha,tree:[{path:'Dati/'+name,mode:'100644',type:'blob',sha:blob.sha},{path:MANIFEST,mode:'100644',type:'blob',sha:manifestBlob.sha}]});
    const commit=await api('/git/commits','POST',{message:'Aggiungi '+name+' e aggiorna manifest',tree:tree.sha,parents:[parent]});
    onStep(4,'Pubblicazione sul branch main…');
    try {
      await api('/git/refs/heads/'+BRANCH,'PATCH',{sha:commit.sha,force:false});
    } catch(err) {
      // If the request was delivered but the response lost, verify before reporting failure.
      try {const actual=await api('/git/ref/heads/'+BRANCH);if(actual.object.sha===commit.sha)return {commit:commit.sha,manifest:next};}catch(_){}
      throw err;
    }
    return {commit:commit.sha,manifest:next};
  }
  setDate(romeNow());
  el.file.addEventListener('change',()=>selectFile(el.file.files[0]));
  ['dragover','dragenter'].forEach(event=>el.drop.addEventListener(event,e=>{e.preventDefault();if(!busy)el.drop.classList.add('drag');}));
  el.drop.addEventListener('dragleave',()=>el.drop.classList.remove('drag'));
  el.drop.addEventListener('drop',e=>{e.preventDefault();el.drop.classList.remove('drag');if(!busy){el.file.value='';selectFile(e.dataTransfer.files[0]);}});
  [el.date,el.time,el.token].forEach(e=>e.addEventListener('input',sync));
  el.form.addEventListener('submit',async e=>{
    e.preventDefault();
    if(busy||!validated||!selected)return;
    const name=targetName(el.date.value,el.time.value);
    const token=el.token.value.trim();
    if(!token)return;
    // Do not retain token in forms or storage or expose it in the UI/log.
    el.token.value='';
    lock(true);el.link.hidden=true;el.progress.hidden=false;el.progress.value=0;
    try {
      const result=await publish(createApi(token),name,selected.bytes,(step,msg)=>{el.progress.value=step;status(msg);});
      showManifest(result.manifest);
      el.progress.value=5;
      status('Caricamento completato: '+name+'\nFile e manifest salvati nello stesso commit. GitHub Pages potrebbe impiegare alcuni minuti per pubblicare la nuova versione.','ok');
      el.link.href='https://github.com/'+REPO+'/commit/'+result.commit;el.link.hidden=false;
      selected=null;validated=false;el.file.value='';el.validation.textContent='File pubblicato correttamente. Seleziona un nuovo file per un altro caricamento.';
    } catch(err) {
      el.progress.hidden=true;status(err.message+' Il token deve essere reinserito per riprovare.','error');
    } finally {lock(false);}
  });
  window.addEventListener('pagehide',()=>{el.token.value='';});
  loadLatest();
})();
