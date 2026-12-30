import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {createImageLookup,imageQuery} from './educationalImages.ts';

const oneKey=(key:string)=>(name:string)=>name==='SERPAPI_API_KEY'?key:undefined;
const question='Draw and explain plant cell.';
const png=createCanvas(1100,800).toBuffer('image/png');
function page(title='Plant cell structure-en.svg',license='Public domain'){
  const name=encodeURIComponent(title);
  const link='https://upload.wikimedia.org/wikipedia/commons/';
  return {title:'File:'+title,imageinfo:[{url:link+name,thumburl:link+'thumb/'+name+'.png',
    descriptionurl:'https://commons.wikimedia.org/wiki/File:'+name,width:1100,height:800,mime:'image/svg+xml',
    extmetadata:{Artist:{value:'<b>Fixture artist</b>'},LicenseShortName:{value:license},
      ImageDescription:{value:'English labelled biology diagram'}}}]};
}
const pngResponse=()=>new Response(png,{headers:{'content-type':'image/png'}});
function fixture(pages:ReturnType<typeof page>[],image=pngResponse){
  const requests:string[]=[];
  const fetcher:typeof fetch=async(url,options)=>{
    requests.push(String(url));
    assert.equal(options?.redirect,'error');
    if(String(url).startsWith('https://commons.wikimedia.org/'))return Response.json({query:{pages}});
    if(String(url).startsWith('https://api.openverse.org/'))return Response.json({results:[]});
    return image();
  };
  return {fetcher,requests};
}
test('only explicit general academic topics reach external providers',async()=>{
  const {fetcher,requests}=fixture([]);
  const lookup=createImageLookup();
  for(const q of ['Explain plant cell for 10 marks.','Draw a flowchart to add two numbers.',
    'Draw a binary search tree using 50, 30, 70, 20 and 40.', 'Explain without a diagram.',
    'Draw y=x','Draw my custom design','Draw a diagram of student@example.org']){
    assert.equal(await lookup(q,'',{fetcher}),null);
  }
  assert.equal(requests.length,0);
  assert.equal(imageQuery('Explain the plant cell.\nFollow-up: Draw its diagram.')?.query,'plant cell labelled educational diagram');
  assert.equal(imageQuery('Draw the architecture of DBMS')?.topic,'dbms architecture');
  assert.equal(imageQuery('Draw plant cell for 10 marks')?.query,imageQuery(question)?.query);
  for(const q of ['animal cell','the structure of a neuron','the human heart','the Standard Impinger','cyclone separator','a four-stroke engine','a half-wave rectifier circuit','the OSI model'])
    assert.ok(imageQuery('Draw and explain '+q),q);
});
test('ranking, signed storage metadata round trip, equivalent cache and alternate',async()=>{
  const lookup=createImageLookup(),{fetcher,requests}=fixture([page('Animal cell structure-en.svg'),page('Plant cell diagram-en.png','All rights reserved'),page(),page('Plant cell labelled-en.png')]);
  const r=await lookup('Draw and explain plant cell for Alice Henderson.','PRIVATE ANSWER',{fetcher});
  assert.equal(r?.meta.title,'Plant cell structure-en.svg');
  assert.equal(r?.meta.author,'Fixture artist');
  const restored=JSON.parse(JSON.stringify({online:r.meta,imagePath:'private/visuals/educational/test.png'}));
  assert.equal(restored.online.sourceUrl,r.meta.sourceUrl);
  assert.ok(!/alice|private|henderson/i.test(requests.join()));
  const count=requests.length;
  assert.equal((await lookup(question.toUpperCase(),'',{fetcher}))?.meta.title,r.meta.title);
  assert.equal(requests.length,count);
  const alt=await lookup(question,'',{fetcher},r.meta.sourceUrl);
  assert.ok(alt&&alt.meta.sourceUrl!==r.meta.sourceUrl);
});
test('unlicensed, irrelevant, private, redirected, oversized, SVG and broken files cannot be selected',async()=>{
  const unsafe=page();unsafe.imageinfo[0].thumburl='https://127.0.0.1/x.png';
  const api=fixture([page('Plant cell structure-en.svg',''),page('Neuron-en.svg'),unsafe]);
  assert.equal(await createImageLookup()(question,'',api),null);
  assert.ok(api.requests.every(r=>!r.includes('127.0.0.1')));
  for(const response of [()=>Response.redirect('https://example.com'),()=>new Response('broken',{status:404}),
    ()=>new Response('<svg/>',{headers:{'content-type':'image/svg+xml'}}),
    ()=>new Response(png,{headers:{'content-type':'image/png','content-length':'99999999'}})]){
    assert.equal(await createImageLookup()(question,'',fixture([page()],response)),null);
  }
});
test('Openverse discovery rechecks the original license following Commons search failure',async()=>{
  const p=page().imageinfo[0];
  const fetcher:typeof fetch=async(url,init)=>{
    if(String(url).includes('generator=search'))return new Response('',{status:503});
    if(String(url).includes('api.openverse.org')){
      assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fixture');
      return Response.json({results:[{foreign_landing_url:p.descriptionurl,url:p.url,license:'pdm'}]});
    }
    assert.equal(new Headers(init?.headers).has('authorization'),false);
    return String(url).includes('titles=')?Response.json({query:{pages:[page()]}}):pngResponse();
  };
  const result=await createImageLookup()(question,'',{fetcher,openverseToken:'fixture'});
  assert.equal(result?.meta.provider,'Openverse');
});
test('vision rejects incorrect image and limits inspection without disclosing prose',async()=>{
  let inspections=0;
  const api=fixture([page(),page('Plant cell labelled-en.svg')]);
  const fetcher:typeof fetch=async(url,init)=>{
    if(!String(url).includes('generativelanguage'))return api.fetcher(url,init);
    assert.doesNotMatch(String(init?.body),/sensitive/);
    return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({correct:++inspections===2,english:true,readable:true,labelled:true})}]}}]});
  };
  const result=await createImageLookup()(question,'sensitive',{fetcher,geminiKey:'test'});
  assert.equal(result?.meta.validation,'vision');
  assert.equal(inspections,2);
});
test('all providers unavailable yields control to AI generation',async()=>{
  const hosts:string[]=[];
  const fetcher:typeof fetch=async(url)=>{hosts.push(new URL(String(url)).hostname);return new Response('',{status:429})};
  assert.equal(await createImageLookup()(question,'',{fetcher,readSecret:oneKey('fixture')}),null);
  assert.deepEqual(hosts,['serpapi.com','commons.wikimedia.org','api.openverse.org']);
});

import {hasIllustrationDetail} from './figure.ts';
import type {SpatialFigure} from '../_shared/aiTutorSpatial.ts';
test('uniform placeholder shapes do not qualify as a biological illustration',()=>{
  const shapes=[1,2,3].map(id=>({id:String(id),parent:'',kind:'ellipse',w:60,h:60}));
  const figure={diagram_type:'biological',scene:{shapes}} as SpatialFigure;
  assert.equal(hasIllustrationDetail(figure),false);
  shapes[1].w=120;
  shapes[2].h=30;
  assert.equal(hasIllustrationDetail(figure),true);
});

const googleHit=(name:string)=>({
  title:name,source:'Wikimedia Commons',link:'https://commons.wikimedia.org/wiki/File:'+encodeURIComponent(name),
  original:'https://upload.wikimedia.org/wikipedia/commons/1/1a/'+encodeURIComponent(name),
  thumbnail:'https://serpapi.com/searches/demo/preview.jpg',license:'Creative Commons'
});
test('SerpApi discovery, original license verification, deduplication and alternative reuse',async()=>{
  const lookup=createImageLookup(),trace:string[]=[],urls:URL[]=[];
  const names=['Animal cell labelled-en.svg','Plant cell structure-en.svg','Plant cell diagram-en.svg'];
  const fetcher:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));urls.push(url);
    assert.equal(init?.redirect,'error');
    if(url.hostname==='serpapi.com')return Response.json({images_results:names.map(googleHit)});
    if(url.hostname==='commons.wikimedia.org'){
      assert.ok(url.searchParams.get('titles')?.includes('File:Plant cell'));
      return Response.json({query:{pages:names.map(name=>page(name))}});
    }
    return pngResponse();
  };
  const config={fetcher,readSecret:oneKey('fixture-only'),trace:(event:string,data:unknown)=>trace.push(JSON.stringify({event,data}))};
  const [result,duplicate]=await Promise.all([lookup(question,'private answer',config),lookup(question.toUpperCase(),'',config)]);
  assert.ok(result);
  assert.equal(result,duplicate);
  assert.equal(result.meta.provider,'Google Images via SerpApi');
  assert.equal(result.meta.sourceWebsite,'commons.wikimedia.org');
  assert.equal(result.meta.license,'Public domain');
  assert.match(result.meta.title,/Plant cell/);
  assert.equal(urls[0].origin+urls[0].pathname,'https://serpapi.com/search');
  assert.deepEqual(Object.fromEntries(urls[0].searchParams),{engine:'google_images',q:imageQuery(question)?.query,api_key:'fixture-only',hl:'en',safe:'active'});
  const alternate=await lookup('Show a labelled diagram of a plant cell.','',config,result.meta.sourceUrl);
  assert.ok(alternate);
  assert.notEqual(alternate.meta.sourceUrl,result.meta.sourceUrl);
  assert.equal(urls.filter(url=>url.hostname==='serpapi.com').length,1);
  assert.doesNotMatch(JSON.stringify([urls.slice(1),result.meta,trace]),/fixture-only|private answer/);
});
test('missing key, quota error and 429 use Commons without forwarding credentials',async()=>{
  for(const status of [0,200,429]){
    const api=fixture([page()]);let calls=0;
    const fetcher:typeof fetch=async(url,init)=>{
      if(String(url).startsWith('https://serpapi.com/')){
        calls++;
        return Response.json({error:'Search quota exhausted'},{status});
      }
      return api.fetcher(url,init);
    };
    const lookup=createImageLookup(),config={fetcher,readSecret:status?oneKey('fake-quota-key'):undefined};
    assert.equal((await lookup(question,'',config))?.meta.provider,'Wikimedia Commons');
    await lookup('Draw animal cell','',config);
    assert.equal(calls,status?1:0);
    assert.doesNotMatch(api.requests.join(),/fake-quota-key/);
  }
});
test('search license claims cannot authorize untrusted or unlicensed files',async()=>{
  const urls:string[]=[];
  const fetcher:typeof fetch=async(input)=>{
    const url=new URL(String(input));urls.push(url.hostname);
    if(url.hostname==='serpapi.com')return Response.json({images_results:[
      {...googleHit('Plant cell-en.svg'),original:'https://127.0.0.1/file.png'},
      {...googleHit('Plant cell-en.svg'),original:'https://openstax.org/a.png',link:'https://openstax.org/chapter'}
    ]});
    if(url.hostname==='openstax.org')return new Response('CC0',{headers:{'content-type':'text/html'}});
    return Response.json({results:[],query:{pages:[]}});
  };
  assert.equal(await createImageLookup()(question,'',{fetcher,readSecret:oneKey('fixture')}),null);
  assert.equal(urls.filter(h=>h==='openstax.org').length,2);
  assert.ok(!urls.includes('127.0.0.1'));
});
test('open textbook requires file-specific license, creator and matching asset',async()=>{
  const original='https://openstax.org/biology/cell.png',link='https://openstax.org/biology/chapter';
  const fetcher:typeof fetch=async(input)=>{
    if(String(input).startsWith('https://serpapi.com/'))return Response.json({images_results:[{title:'Plant cell',original,link}]});
    if(String(input)===link)return new Response('<script type="application/ld+json">'+JSON.stringify({
      '@type':'ImageObject',name:'Plant cell structure English',contentUrl:original,creator:{name:'Test author'},
      license:'https://creativecommons.org/licenses/by/4.0/',width:1100,height:800
    })+'</script>',{headers:{'content-type':'text/html'}});
    assert.equal(input,original);
    return pngResponse();
  };
  const result=await createImageLookup()(question,'',{fetcher,readSecret:oneKey('fixture')});
  assert.equal(result?.meta.sourceWebsite,'openstax.org');
  assert.equal(result?.meta.license,'CC BY 4.0');
});

test('authentication, quota and rate limits rotate individual slots',async()=>{
  const lookup=createImageLookup();
  const names:string[]=[],sent:string[]=[],events:unknown[]=[];
  const secrets:Record<string,string>={
    SERPAPI_API_KEY:'expired-test',SERPAPI_API_KEY_1:'expired-test',
    SERPAPI_API_KEY_2:'quota-test',SERPAPI_API_KEY_4:'limited-test',SERPAPI_API_KEY_5:'active-test',
    GEMINI_API_KEY:'other',GROQ_API_KEY:'other',NVIDIA_API_KEY:'other',SERPAPI_TEXT_API_KEY:'other'
  };
  const settings={
    readSecret:(name:string)=>{names.push(name);return secrets[name]},
    trace:(stage:string,data:unknown)=>events.push({stage,data}),
    fetcher:async(input:RequestInfo|URL)=>{
      const url=new URL(String(input));
      if(url.hostname==='serpapi.com'){
        const key=url.searchParams.get('api_key')!;
        sent.push(key);
        if(key==='expired-test')return new Response('',{status:401});
        if(key==='quota-test')return Response.json({error:'Your account has run out of searches.'});
        if(key==='limited-test')return new Response('slow down',{status:429,headers:{'retry-after':'120'}});
        return Response.json({images_results:[googleHit('Plant cell structure-en.svg')]});
      }
      assert.equal(url.searchParams.has('api_key'),false);
      return url.hostname==='commons.wikimedia.org'?Response.json({query:{pages:[page()]}}):pngResponse();
    }
  };
  for(const q of ['Explain plant cell','Draw a flowchart for addition'])await lookup(q,'',settings);
  assert.equal(names.length,0);
  const r=await lookup(question,'',settings);
  assert.equal(r?.meta.provider,'Google Images via SerpApi');
  assert.deepEqual(sent,['expired-test','quota-test','limited-test','active-test']);
  const readCount=names.length;
  await lookup(question.toUpperCase(),'',settings);
  assert.equal(names.length,readCount);
  await lookup('Draw a plant cell membrane.','',settings);
  assert.deepEqual(sent.slice(0,4),['expired-test','quota-test','limited-test','active-test']);
  assert.ok(sent.slice(4).every(key=>key==='active-test'));
  assert.ok(names.every(name=>/^SERPAPI_API_KEY(?:_\d+)?$/.test(name)));
  assert.doesNotMatch(JSON.stringify([events,r?.meta]),/-test|other/);
});
test('exhausted or absent secrets fall through to Commons and then Openverse',async()=>{
  for(const count of [0,2]){
    const hosts:string[]=[];
    const fetcher:typeof fetch=async input=>{
      const host=new URL(String(input)).hostname;hosts.push(host);
      if(host==='serpapi.com')return Response.json({error:'invalid API key'},{status:403});
      return Response.json({},{status:503});
    };
    const result=await createImageLookup()(question,'',{fetcher,
      readSecret:name=>count&&['SERPAPI_API_KEY_1','SERPAPI_API_KEY_3'].includes(name)?name:undefined});
    assert.equal(result,null);
    assert.deepEqual(hosts,[...Array(count).fill('serpapi.com'),'commons.wikimedia.org','api.openverse.org']);
  }
});
test('provider-wide blocks and invalid search parameters do not rotate credentials',async()=>{
  for(const [status,error] of [[429,'Service-wide rate limit'],[400,'Invalid query parameter']] as const){
    const api=fixture([page()]);let calls=0;
    const result=await createImageLookup()(question,'',{readSecret:name=>name,fetcher:async(input,init)=>{
      if(new URL(String(input)).hostname!=='serpapi.com')return api.fetcher(input,init);
      calls++;return Response.json({error},{status});
    }});
    assert.equal(calls,1);
    assert.equal(result?.meta.provider,'Wikimedia Commons');
  }
});

import {diagramCategory,displayState,visualVersion} from '../_shared/aiTutorIllustrationPolicy.ts';
test('complex illustrations never use a stored geometric scene, retry is bounded',()=>{
  for(const topic of ['animal cell','plant cell','human heart','human brain','human digestive system','neuron','Standard Impinger','cyclone separator','jet engine','scientific apparatus','engineering equipment']){
    const question='DRAW AND EXPLAIN '+topic;
    assert.equal(diagramCategory(question),'illustration',topic);
    const previous={question,status:'ready',pending:false,figure:{diagram_type:'biological',scene:{shapes:[]}}};
    const next=displayState(previous,true);
    assert.equal(next.figure,undefined);
    assert.equal(next.pending,true);
    assert.equal(displayState(previous,false).status,'failed');
    assert.equal(displayState({...previous,visualVersion},true).pending,false);
    assert.equal(displayState({...previous,question:'Explain '+topic},true).status,'not_required');
    assert.ok(previous.figure);
  }
  for(const q of ['Draw a binary search tree','Draw a flowchart to add two numbers','Plot a graph','Draw a UML diagram'])assert.equal(diagramCategory(q),'dynamic');
  for(const q of ['Draw the architecture of a computer','Draw a block diagram of a computer','Draw a circuit diagram'])assert.equal(diagramCategory(q),'technical');
});
test('busy full text search uses the independent file index, refresh bypasses image cache',async()=>{
  const lookup=createImageLookup();
  let searches=0;
  const fetcher:typeof fetch=async(input)=>{
    const url=new URL(String(input));
    if(url.searchParams.get('generator')==='search'){
      searches++;
      return Response.json({error:{code:'cirrussearch-too-busy-error'}});
    }
    if(url.searchParams.get('generator')==='allimages'){
      assert.equal(url.searchParams.get('gaiprefix'),'Plant cell');
      return Response.json({query:{pages:[page()]}});
    }
    return pngResponse();
  };
  assert.equal((await lookup(question,'',{fetcher}))?.meta.version,visualVersion);
  await lookup(question,'',{fetcher});
  assert.equal(searches,4);
  await lookup(question,'',{fetcher,refresh:true});
  assert.equal(searches,8);
});
test('verification outage preserves high-confidence metadata but never overrides negative vision verdicts',async()=>{
  for(const rejected of [false,true]){
    const api=fixture([page()]);
    const fetcher:typeof fetch=async(url,init)=>{
      if(!String(url).includes('generativelanguage'))return api.fetcher(url,init);
      if(!rejected)return Response.json({},{status:429});
      return Response.json({candidates:[{content:{parts:[{text:'{"correct":false}'}]}}]});
    };
    const result=await createImageLookup()(question,'',{fetcher,geminiKey:'fixture'});
    if(rejected)assert.equal(result,null);
    else assert.equal(result?.meta.validation,'metadata');
  }
});

test('English diagram categories can qualify a language-neutral filename without admitting foreign variants',async()=>{
  const file=page('Cyclone separator.svg');
  const foreign=page('Cyclone separator-fr.svg');
  for(const p of [file,foreign])Object.assign(p.imageinfo[0].extmetadata,{Categories:{value:'Engineering|English-language SVG diagrams'}});
  const result=await createImageLookup()('Draw and explain cyclone separator.','',fixture([foreign,file]));
  assert.equal(result?.meta.title,'Cyclone separator.svg');
});

test('unseen subjects survive instructional phrases, marks, hyphens, numbers and context',()=>{
  for(const [q,expected] of [
    ['Draw and explain gravity settling chamber.','gravity settling chamber'],
    ['DRAW THE DIAGRAM OF A FOUR-STROKE ENGINE.','four stroke engine'],
    ['Explain electrostatic precipitator with a neat sketch for 10 marks.','electrostatic precipitator'],
    ['Draw and explain the architecture of an 8086 microprocessor.','8086 microprocessor architecture'],
    ['Explain a Babinet compensator.\nFollow-up: Draw its diagram.','babinet compensator'],
    ['Draw the diagram for a Kelvin double bridge.','kelvin double bridge'],
  ])assert.equal(imageQuery(q)?.topic,expected,q);
});
test('empty Google results reformulate before real-provider fallback, retry reverses the initial query',async()=>{
  const q='Draw a Michelson interferometer';
  const queries:string[]=[];
  const lookup=createImageLookup();
  const fetcher:typeof fetch=async input=>{
    const u=new URL(String(input));
    if(u.hostname==='serpapi.com'){
      queries.push(u.searchParams.get('q')!);
      return Response.json({images_results:[]});
    }
    return Response.json({results:[],query:{pages:[]}});
  };
  await lookup(q,'',{fetcher,readSecret:oneKey('test')});
  assert.equal(queries.length,2);
  assert.notEqual(queries[0],queries[1]);
  await lookup(q,'',{fetcher,readSecret:oneKey('test'),refresh:true});
  assert.equal(queries[2],queries[1]);
});

test('article discovery rechecks the original Commons license and block diagram subject',async()=>{
  for(const [model,license] of [['8123','Public domain'],['8999','Public domain'],['8123','All rights reserved']]){
    const record=page('Example '+model+' block scheme.svg',license);
    record.imageinfo[0].extmetadata.ImageDescription.value='Block diagram of the '+model+' processor';
    const fetcher:typeof fetch=async input=>{
      const url=new URL(String(input));
      if(url.hostname==='en.wikipedia.org')return Response.json({query:{pages:[{images:[{title:record.title}]}]}});
      if(url.hostname==='commons.wikimedia.org')return Response.json({query:{pages:url.searchParams.has('titles')?[record]:[]}});
      if(url.hostname==='upload.wikimedia.org')return pngResponse();
      return Response.json({results:[]});
    };
    const result=await createImageLookup()('Draw the architecture of an 8123 processor','',{fetcher});
    assert.equal(!!result,model==='8123'&&license==='Public domain');
  }
});

test('localized Commons deeds retain attribution and portrait WebP can replace a small thumbnail',async()=>{
  const p=page('Cyclonic separation principle.webp','CC0');
  const info=p.imageinfo[0];
  Object.assign(info,{mime:'image/webp',width:410,height:990});
  Object.assign(info.extmetadata,{LicenseUrl:{value:'http://creativecommons.org/publicdomain/zero/1.0/deed.en'},
    UsageTerms:{value:'Creative Commons Zero, Public Domain Dedication'},
    ImageDescription:{value:'Diagram of the cyclonic separation principle'}});
  let downloads=0;
  const api=fixture([p],()=>{
    const bytes=++downloads===1?createCanvas(80,100).toBuffer('image/webp'):createCanvas(410,990).toBuffer('image/webp');
    return new Response(bytes,{headers:{'content-type':'image/webp'}});
  });
  const result=await createImageLookup()('Draw cyclone separator','',api);
  assert.equal(result?.mime,'image/webp');
  assert.equal(result?.meta.licenseUrl,'https://creativecommons.org/publicdomain/zero/1.0/');
  assert.equal(downloads,2);
});
test('refresh skips failed downloads and reports rejected files separately',async()=>{
  const reasons:string[]=[];
  const lookup=createImageLookup();
  const api=fixture([page(),page('Plant cell illustration.svg','All rights reserved')],()=>new Response('gone',{status:404}));
  const trace=(stage:string,d:Record<string,unknown>)=>{if(stage==='candidate')reasons.push(String(d.candidate_rejection_reason))};
  for(const refresh of [false,true])await lookup(question,'',{...api,trace,refresh});
  assert.ok(reasons.includes('unverified_license'));
  assert.ok(reasons.includes('already_seen'));
  assert.equal(api.requests.filter(url=>url.includes('upload.wikimedia')).length,1);
});

import {publicAddress} from './publicImageRequest.ts';
import {publicSource} from '../_shared/aiTutorImageSources.ts';

test('public HTTPS discovery and pinned destination restrictions',()=>{
  for(const ip of ['127.0.0.1','0.0.0.0','192.168.1.2','169.254.169.254','100.64.1.2','172.31.0.1','10.0.0.1','::1','168.63.129.16'])assert.equal(publicAddress(ip),false);
  for(const url of ['https://2130706433/','https://user@example.com/','https://[::1]/','https://site.local/','http://example.com','https://example.com:8888'])assert.equal(publicSource(url),'');
  assert.equal(imageQuery('Draw and explain brain in biology for 5 marks')?.topic,'brain');
});

test('rank beyond the first twelve results and verify extensionless publisher CDN assets',async()=>{
  const original='https://cdn.publisher.org/assets/abc?width=1200';
  const link='https://publisher.org/lesson';
  const events:Record<string,unknown>[]=[];
  const lookup=createImageLookup();
  const fetcher:typeof fetch=async input=>{
    if(String(input).startsWith('https://serpapi.com/'))return Response.json({images_results:[
      ...Array.from({length:99},(_,i)=>({title:'Irrelevant',original:'https://publisher.org/'+i,link})),
      {title:'Human brain anatomy diagram',source:'Publisher',original,link}
    ]});
    if(input===link)return new Response('<script type="application/ld+json">'+JSON.stringify({
      '@type':'ImageObject',name:'Human brain anatomy diagram English',contentUrl:original,creator:{name:'Artist'},
      license:'https://creativecommons.org/licenses/by/4.0/'
    })+'</script>',{headers:{'content-type':'text/html'}});
    return input===original?pngResponse():Response.json({});
  };
  const got=await lookup('Draw human brain','',{fetcher,readSecret:oneKey('fixture'),trace:(stage,d)=>events.push({stage,...d})});
  assert.equal(got?.mime,'image/png');
  assert.equal(got?.meta.sourceWebsite,'publisher.org');
  assert.ok(events.some(e=>e.stage==='google_results'&&e.eligible_sources===100));
  assert.ok(!events.some(e=>e.fallback_reason==='no_search_results'));
});

test('source record and Openverse attribution must agree on the exact file and license',async()=>{
  for(const sameFile of [true,false]){
    const p=page('Plant cell structure-en.svg','CC BY 4.0');
    const info=p.imageinfo[0];
    const license='https://creativecommons.org/licenses/by/4.0/';
    info.extmetadata.Artist.value='';
    Object.assign(info.extmetadata,{LicenseUrl:{value:license},AttributionRequired:{value:'true'}});
    const fetcher:typeof fetch=async input=>{
      const u=new URL(String(input));
      if(u.hostname==='api.openverse.org')return Response.json({results:[{foreign_landing_url:info.descriptionurl,
        url:info.url+(sameFile?'':'other'),attribution:'Structure by Example Author',license:'by',license_url:license}]});
      if(u.hostname==='upload.wikimedia.org')return pngResponse();
      return Response.json({query:{pages:u.searchParams.has('titles')?[p]:[]}});
    };
    const result=await createImageLookup()(question,'',{fetcher});
    assert.equal(result?.meta.author,sameFile?'Structure by Example Author':undefined);
  }
});
test('a later empty fallback cannot erase raw Google results or authorize cross-site images',async()=>{
  const events:Record<string,unknown>[]=[];
  const original='https://other-cdn.org/asset?id=3',link='https://publisher.org/chapter';
  const fetcher:typeof fetch=async input=>{
    const u=new URL(String(input));
    if(u.hostname==='serpapi.com')return Response.json({images_results:[{title:'Plant cell structure English',link,original}]});
    if(String(input)===link)return new Response('<script type="application/ld+json">'+JSON.stringify({
      '@type':'ImageObject',contentUrl:original,creator:{name:'Artist'},license:'https://creativecommons.org/licenses/by/4.0/'
    })+'</script>',{headers:{'content-type':'text/html'}});
    if(String(input)===original)return pngResponse();
    return Response.json({results:[],query:{pages:[]}});
  };
  assert.equal(await createImageLookup()(question,'',{fetcher,readSecret:oneKey('fixture'),trace:(stage,d)=>events.push({stage,...d})}),null);
  assert.ok(events.some(e=>e.candidate_rejection_reason==='unverified_license'));
  assert.ok(!events.some(e=>e.fallback_reason==='no_search_results'));
});

test('irrelevant and corrupt candidates give way to a decodable licensed alternative',async()=>{
  let files=0;
  const reasons:string[]=[];
  const api=fixture([page('Glacier diagram.svg'),page(),page('Plant cell labelled-en.svg')],()=>
    ++files===1?new Response('broken',{headers:{'content-type':'image/png'}}):pngResponse());
  const r=await createImageLookup()(question,'',{...api,trace:(_,fields)=>{
    if(fields.candidate_rejection_reason)reasons.push(String(fields.candidate_rejection_reason));
  }});
  assert.ok(r);
  assert.equal(files,2);
  assert.ok(reasons.includes('invalid_raster_or_dimensions'),JSON.stringify(reasons));
  assert.ok(reasons.includes('low_relevance'),JSON.stringify(reasons));
});

test('dynamic Vault slots honor capability, deduplicate and fail over on invalid credentials',async()=>{
  for(const status of [401,429,503,0]){
    const sent:string[]=[], events:string[]=[];
    const {fetcher}=fixture([page()]);
    const lookup=createImageLookup();
    const result=await lookup(question,'',{
      credentials:async()=>new Map([['GEMINI_API_KEY','other'],['SERPAPI_API_KEY','first'],['SERPAPI_API_KEY_2','first'],['SERPAPI_API_KEY_59','second']]),
      usage:async(slot,category)=>{events.push(slot+':'+category)},
      fetcher:async(input,init)=>{
        const url=new URL(String(input));
        if(url.hostname!=='serpapi.com')return fetcher(input,init);
        sent.push(url.searchParams.get('api_key')!);
        if(!status&&sent.length===1)throw new DOMException('timeout','TimeoutError');
        if(sent.length===1)return Response.json({},{status});
        return Response.json({images_results:[googleHit('Plant cell structure-en.svg')]});
      }
    });
    assert.ok(result);
    assert.deepEqual(sent,['first','second']);
    assert.ok(events.includes('SERPAPI_API_KEY_59:success'));
    assert.doesNotMatch(events.join(),/first|second|other/);
  }
});

test('three distinct search slots rotate after quota and timeout, cache hits use none',async()=>{
  const lookup=createImageLookup();
  const sent:string[]=[];
  const {fetcher}=fixture([page()]);
  const settings={
    credentials:async()=>new Map([['SERPAPI_API_KEY','slot1'],['SERPAPI_API_KEY_2','slot2'],['SERPAPI_API_KEY_3','slot3']]),
    fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=new URL(String(input));
      if(url.hostname!=='serpapi.com')return fetcher(input,init);
      sent.push(url.searchParams.get('api_key')!);
      if(sent.length===1)return Response.json({error:'quota exhausted'},{status:429});
      if(sent.length===2)throw new DOMException('timeout','TimeoutError');
      return Response.json({images_results:[googleHit('Plant cell structure-en.svg')]});
    }
  };
  assert.equal(await lookup('Explain a plant cell','',settings),null);
  const first=await lookup(question,'',settings);
  assert.equal(first?.meta.provider,'Google Images via SerpApi');
  assert.equal(await lookup(question.toUpperCase(),'',settings),first);
  assert.deepEqual(sent,['slot1','slot2','slot3']);
  assert.doesNotMatch(JSON.stringify(first?.meta),/slot[123]/);
});

test('concurrent independent image searches reserve separate slots and respect cooldown expiry',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1700000000000});
  const lookup=createImageLookup();
  const seen:string[]=[];
  const {fetcher}=fixture([page()]);
  const settings={
    credentials:async()=>new Map([['SERPAPI_API_KEY','a'],['SERPAPI_API_KEY_2','b'],['SERPAPI_API_KEY_3','c']]),
    fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=new URL(String(input));
      if(url.hostname!=='serpapi.com')return fetcher(input,init);
      seen.push(url.searchParams.get('api_key')!);
      await new Promise(r=>setTimeout(r,1));
      return new Response(null,{status:429,headers:{'Retry-After':'120'}});
    }
  };
  await Promise.all([lookup(question,'',settings),lookup('Draw a plant cell membrane.','',settings)]);
  assert.deepEqual(seen,['a','b','c']);
  t.mock.timers.tick(61000);
  await lookup('Draw a labelled animal cell','',settings);
  assert.equal(seen.length,3);
  t.mock.timers.tick(61000);
  await lookup('Draw a labelled human heart','',settings);
  assert.ok(seen.length>3);
});
