// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,test,vi} from 'vitest';
import {PdfReferenceDiagram} from '../src/components/rag/PdfReferenceDiagram';
import type {PdfQuestionHistory} from '../src/services/pdfLearning/questionService';

const invoke=vi.hoisted(()=>vi.fn());
vi.mock('../src/lib/supabase',()=>({supabase:{functions:{invoke}}}));

test('PDF figures win, history is cache-only and explicit visual requests send just the owned turn ID',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.useFakeTimers();
  const container=document.body.appendChild(document.createElement('div'));
  const root=createRoot(container);
  const show=async(question:string,fresh:boolean,original=false)=>{
    const item={id:crypto.randomUUID(),question,status:'answered',source_pages:original?[{page:1,diagram:{box:null,figure:'1'}}]:[]} as PdfQuestionHistory;
    await act(async()=>root.render(<PdfReferenceDiagram key={item.id} item={item} fresh={fresh}/>));
    await act(async()=>vi.runAllTimersAsync().then(()=>{}));
    return item.id;
  };
  try {
    invoke.mockResolvedValue({data:{diagram:null}});
    await show('Explain photosynthesis',true);
    await show('Do not draw a diagram of a plant cell',true);
    await show('Draw a plant cell',true,true);
    expect(invoke).not.toHaveBeenCalled();
    const id=await show('DRAW A PLANT CELL',false);
    expect(invoke.mock.calls[0][1].body).toEqual({action:'pdf_reference_diagram',historyId:id,cacheOnly:true});
    invoke.mockResolvedValue({data:{diagram:{url:'https://example.invalid/reference',caption:'Plant cell',source:'https://example.invalid/source'}}});
    const current=await show('Draw a plant cell',true);
    expect(invoke.mock.calls[1][1].body).toEqual({action:'pdf_reference_diagram',historyId:current,cacheOnly:false});
    expect(container.querySelector('img')?.alt).toBe('Plant cell');
    await act(async()=>Array.from(container.querySelectorAll('button')).find(b=>b.textContent==='Zoom in')!.click());
    expect(container.querySelector('output')?.textContent).toBe('125%');
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    await act(async()=>root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
