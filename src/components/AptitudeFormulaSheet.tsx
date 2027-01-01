import { memo } from 'react';
import katex from 'katex';
import { quantitativeSheets } from '../data/aptitudeGuides/formulaSheets';

// Only static syllabus TeX reaches this bounded cache. No account data.
const rendered = new Map<string,string>();
function MathText({ tex }: { tex: string }) {
  let html=rendered.get(tex);
  if(html===undefined){
    html=katex.renderToString(tex,{trust:false,strict:'error'});
    if(rendered.size>=256)rendered.delete(rendered.keys().next().value!);
    rendered.set(tex,html);
  }
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

export const AptitudeFormulaSheet = memo(function AptitudeFormulaSheet({ topicId }: { topicId: string }) {
  const groups = quantitativeSheets[topicId];
  if (!groups) return null;
  return (
    <section aria-label="Formula Sheet" className="min-w-0 text-[13px] leading-5 text-slate-900 dark:text-slate-100">
      <h3 className="mb-2 border-b-2 border-indigo-500 pb-1 text-xs font-bold uppercase tracking-widest text-indigo-700 dark:text-indigo-300">
        Formula Sheet &middot; {groups.reduce((n,g) => n + g.formulas.length, 0)} formulas
      </h3>
      <div className="columns-1 gap-4 md:columns-2" data-revision-columns>
        {groups.map(({ title, definitions, formulas, shortcut, example }, index) => (
          <section key={title} className="mb-4 break-inside-avoid">
            <h4 className="flex items-center gap-2 bg-indigo-50 px-2 py-1 text-sm font-bold dark:bg-indigo-950">
              <span className="rounded bg-indigo-700 px-1.5 text-xs leading-5 text-white">{index + 1}</span>{title}
            </h4>
            <p className="my-1 text-slate-600 dark:text-slate-300">{definitions}</p>
            <dl className="space-y-1">
              {formulas.map(({ name, tex, condition }, i) => (
                <div key={name} className={i === 0 ? 'rounded border border-indigo-300 px-2 py-1 dark:border-indigo-400' : 'border-b border-slate-200 pb-1 dark:border-slate-500'}>
                  <dt className="text-xs font-semibold text-indigo-800 dark:text-indigo-200">{name}</dt>
                  <dd className="overflow-x-auto py-1"><MathText tex={tex}/></dd>
                  {condition && <dd className="text-xs text-slate-600 dark:text-slate-300">{condition}</dd>}
                </div>
              ))}
            </dl>
            <div className="mt-1 rounded bg-emerald-50 px-2 py-1 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
              <b>Example &middot; </b>{example.prompt}
              <div className="flex flex-wrap items-center gap-1 py-1">
                <span className="max-w-full overflow-x-auto"><MathText tex={example.calculation}/></span>
                <span aria-hidden>&rarr;</span>
                <strong className="max-w-full overflow-x-auto rounded bg-emerald-200 px-1 dark:bg-emerald-800"><MathText tex={example.answer}/></strong>
              </div>
            </div>
            <p className="mt-1 text-xs"><b>Shortcut </b>{shortcut}</p>
          </section>
        ))}
      </div>
    </section>
  );
});
