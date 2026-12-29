import React, { useEffect, useRef, useState } from 'react';
import type { Exam } from '../lib/examPreparation';
import { Button } from './ui/Button';

export function preferenceDraft(exams: Exam[]) {
  return exams.map(({id,subject,date,difficulty,preparationLevel}) => ({
    id, subject, date, difficulty: difficulty === 'Hard' ? 'Difficult' as const : difficulty,
    preparationLevel: preparationLevel === 'Advanced' ? 'Well Prepared' as const : preparationLevel,
  }));
}

type Draft = ReturnType<typeof preferenceDraft>;

export function PreferenceDialog({exams, onCancel, onSave}: {
  exams: Exam[]; onCancel: () => void; onSave: (rows: Draft) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows,setRows] = useState(() => preferenceDraft(exams));
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby="edit-preferences-title"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}
    className="m-auto w-[94vw] max-w-2xl rounded-2xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-100">
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      try { await onSave(rows); }
      catch { setError('Could not verify all changes. Check your connection and retry.'); setBusy(false); }
    }}>
      <h2 id="edit-preferences-title" className="text-xl font-bold">Change Difficulty</h2>
      <div className="my-4 max-h-[55vh] divide-y divide-slate-200 overflow-y-auto dark:divide-slate-700">
        {rows.map(row => <fieldset key={row.id} disabled={busy} className="min-w-0 py-3">
          <legend className="break-words pt-3 font-semibold">{row.subject} <span className="text-sm font-normal text-slate-500 dark:text-slate-300">{row.date}</span></legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {(['difficulty','preparationLevel'] as const).map(field => <label key={field} className="text-sm">
              {field === 'difficulty' ? 'Difficulty' : 'Preparation level'}
              <select required className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 p-2 dark:border-slate-600 dark:bg-slate-800"
                value={row[field] || ''} onChange={event => {
                  const value = event.target.value;
                  setRows(current => current.map(r => r.id === row.id ? {...r,[field]:value} : r));
                }}>
                <option value="" disabled>Select</option>
                {(field === 'difficulty' ? ['Easy','Medium','Difficult'] : ['Beginner','Intermediate','Well Prepared']).map(v =>
                  <option key={v}>{v}</option>)}
              </select>
            </label>)}
          </div>
        </fieldset>)}
      </div>
      {error && <p role="alert" className="mb-3 text-rose-600 dark:text-rose-300">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" isLoading={busy}>Save Changes</Button>
      </div>
    </form>
  </dialog>;
}
