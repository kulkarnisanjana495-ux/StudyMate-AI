// Isolated Chrome + installed Supabase SDK. Local HTTP fixture, no project credentials.
const http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const objects=new Map();
let doc;
const server=http.createServer(async(req,res)=>{
  if(req.url==='/sdk.js'||req.url==='/original.js'){
    res.setHeader('Content-Type','text/javascript');
    return res.end(fs.readFileSync(req.url==='/sdk.js'?'node_modules/@supabase/supabase-js/dist/umd/supabase.js':'src/services/ai/timetableOriginal.js'));
  }
  if(req.url==='/'){
    res.setHeader('Content-Type','text/html');
    return res.end(`<body><img src="/hold">running<script src="/sdk.js"></script><script type="module">
      import {originalPath,ownedPath,verifyOriginal,fingerprintFile} from '/original.js';
      try {
      const client=supabase.createClient(location.origin,'local-test');
      const bucket=client.storage.from('exam-timetables');
      const filename='5th sem BE CSE 2nd CIE TT.pdf';
      for(const key of ['u/d/'+encodeURIComponent(filename),originalPath('u','d',filename)]){
        const file=new File(['fixture'],filename);
        const result=await bucket.upload(key,file);
        if(result.error)throw result.error;
        const stored=result.data.path;
        const actual=ownedPath({storage_path:stored,storage_bucket:'exam-timetables',user_id:'u',id:'d'},'u','d');
        if((await bucket.info(stored)).data.name!==actual)throw Error('GET mismatch');
        if(key.includes('%20')){
          await bucket.remove([stored]);
          if(!(await bucket.info(stored)).data) throw Error('legacy mismatch was not reproduced');
        }
        const doc={id:'d',user_id:'u',storage_bucket:'exam-timetables',storage_path:stored,
          original_filename:filename,file_fingerprint:await fingerprintFile(file)};
        await client.from('exam_timetable_documents').insert(doc);
        if((await verifyOriginal(client,'u','d',file)).path!==actual)throw Error('verification mismatch');
        if((await verifyOriginal(client,'u','d')).path!==actual)throw Error('reload mismatch');
        if((await bucket.remove([actual])).error)throw Error('remove failed');
      }
      document.body.textContent='PASS';
      } catch(e){document.body.textContent='FAIL '+e.message+' '+e.stack;}
    </script>`);
  }
  if(req.url==='/hold') return setTimeout(()=>res.end(),1800);
  if(req.url.startsWith('/rest/v1/exam_timetable_documents')){
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    if(req.method==='POST')doc=JSON.parse(Buffer.concat(chunks));
    if(req.method==='PATCH')Object.assign(doc,JSON.parse(Buffer.concat(chunks)));
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify(req.headers.accept?.includes('vnd.pgrst.object') ? doc : [doc]));
  }
  if(!req.url.startsWith('/storage/v1/object/')){res.statusCode=404;return res.end();}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const key=decodeURIComponent(req.url.split('exam-timetables/')[1]||'');
  res.setHeader('Content-Type','application/json');
  if(req.method==='POST'){
    const upload = await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
    objects.set(key,Buffer.from(await upload.get('').arrayBuffer()));
    console.log('Uploaded key:',key);
    return res.end(JSON.stringify({Key:'exam-timetables/'+key}));
  }
  if(req.method==='DELETE'){
    const {prefixes}=JSON.parse(Buffer.concat(chunks));
    console.log('DELETE body:',prefixes);
    prefixes.forEach(item=>objects.delete(item));
    return res.end('[]');
  }
  if(!req.url.includes('/info/') && objects.has(key)){
    res.setHeader('Content-Type','application/pdf');
    return res.end(objects.get(key));
  }
  return res.end(JSON.stringify(objects.has(key)?{name:key,bucket_id:'exam-timetables'}:null));
});
server.listen(0,'127.0.0.1',()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'study-storage-test-'));
  const chrome=spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new','--no-first-run','--disable-background-networking','--dump-dom','--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port],
    {windowsHide:true,timeout:30000,stdio:['ignore','pipe','ignore']});
  let html='';
  chrome.stdout.on('data',chunk=>html+=chunk);
  chrome.on('close',()=>{
    server.close();
    if(!html.includes('<body>PASS')||objects.size){console.log(html.slice(0,600));process.exitCode=1;}
    else console.log('PASS: reproduced URL/JSON mismatch, verified original bytes, reload, normalized removal and opaque upload key');
  });
});
