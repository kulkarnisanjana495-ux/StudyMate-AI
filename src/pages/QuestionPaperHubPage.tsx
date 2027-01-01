import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bookmark, FileText, FolderOpen, Plus, Search, Trash2, UploadCloud } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../hooks/useAuth';
import {
  DEPARTMENT_CATALOG,
  filterDepartments,
  OTHER_DEPARTMENT_ID,
  OTHER_DEPARTMENT_LABEL,
} from '../constants/departments';
import {
  addPaperBookmark,
  deleteQuestionPaper,
  createQuestionPaperUrl,
  listBookmarkedPaperIds,
  listQuestionPapers,
  removePaperBookmark,
  uploadQuestionPaper,
  validateQuestionPaperFile,
} from '../services/questionPapers/questionPaperService';
import { supabase } from '../lib/supabase';
import type { QuestionPaper, QuestionPaperFilters } from '../types/questionPaper';
type Uploader = { id:string; display_name:string|null; account_role:'admin'|'student'|null };

const emptyFilters: QuestionPaperFilters = { department: '', semester: '', subject: '', examYear: '', examType: '', college: '' , search: '', university: '' };
const paperFields: { key: keyof QuestionPaperFilters; label: string }[] = [
  { key: 'college', label: 'College' },
  { key: 'department', label: 'Department' },
  { key: 'semester', label: 'Semester' },
  { key: 'subject', label: 'Subject' },
  { key: 'examYear', label: 'Exam Year' },
  { key: 'examType', label: 'Exam Type' },
];
const semesters = ['1st Semester', '2nd Semester', '3rd Semester', '4th Semester', '5th Semester', '6th Semester', '7th Semester', '8th Semester'];
const examTypes = ['End Semester', 'Mid Semester', 'Supplementary', 'Internal', 'Other'];

export const QuestionPaperHubPage: React.FC<{adminPortal?:boolean}> = ({adminPortal=false}) => {
  const { user, profile } = useAuth();
  const [adminCollege,setAdminCollege] = useState('');
  const uploadCollege = adminPortal ? adminCollege : profile?.college_name?.trim();
  const [activeHubView, setActiveHubView] = useState<'explore' | 'saved'>('explore');
  const request = React.useRef(0);
  const [limit, setLimit] = useState(24);
  const [availablePapers, setAvailablePapers] = useState<QuestionPaper[]>([]);
  const [myPapers, setMyPapers] = useState<QuestionPaper[]>([]);
  const [bookmarkedPaperIds, setBookmarkedPaperIds] = useState<Set<string>>(() => new Set());
  const [bookmarkingPaperId, setBookmarkingPaperId] = useState<string | null>(null);
  const [bookmarkError, setBookmarkError] = useState('');
  const [bookmarkSuccess, setBookmarkSuccess] = useState('');
  const [uploaderProfiles, setUploaderProfiles] = useState<Record<string, Uploader>>({});
  const [uploaderError, setUploaderError] = useState('');
  const [filters, setFilters] = useState<QuestionPaperFilters>(emptyFilters);
  const papers = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    return availablePapers.filter(paper =>
      (!filters.college || paper.college_name === filters.college) &&
      (!filters.department || paper.department === filters.department) &&
      (!filters.subject || paper.subject === filters.subject) &&
      (!filters.semester || paper.semester === filters.semester) &&
      (!filters.examYear || String(paper.exam_year) === filters.examYear) &&
      (!filters.examType || paper.exam_type === filters.examType) &&
      (!search || [paper.title, paper.university, paper.college_name, paper.subject, paper.department, paper.exam_type, paper.semester, paper.exam_year]
        .some(value => String(value).toLowerCase().includes(search))));
  }, [availablePapers, filters]);
  const [loading, setLoading] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pageError, setPageError] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleteSuccess, setDeleteSuccess] = useState('');
  const [paperToDelete, setPaperToDelete] = useState<QuestionPaper | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [departmentSearch, setDepartmentSearch] = useState('');
  const [selectedDepartmentChoice, setSelectedDepartmentChoice] = useState('');
  const [customDepartment, setCustomDepartment] = useState('');
  const [form, setForm] = useState({ title: '', university: '', department: '', semester: '', subject: '', examYear: String(new Date().getFullYear()), examType: '' });

  const filteredDepartments = useMemo(() => filterDepartments(departmentSearch), [departmentSearch]);

  const refresh = useCallback(async () => {
    const generation = ++request.current;
    if (!user) {
      setMyPapers([]);
      setAvailablePapers([]);
      setBookmarkedPaperIds(new Set());
      setUploaderProfiles({});
      setBookmarkError('');
      setBookmarkSuccess('');
      setPageError('Sign in to browse and upload question papers.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setPageError('');
    try {
      if (adminPortal) {
        const {data,error} = await supabase.rpc('paper_access');
        if (generation !== request.current) return;
        if (error || !data) throw new Error('Sign in again with your administrator secret to access papers.');
        setAdminCollege(data);
      }
      const [catalog, bookmarks] = await Promise.all([
        listQuestionPapers(emptyFilters),
        Promise.allSettled([listBookmarkedPaperIds(user.id)]).then(([result]) => result),
      ]);
      if (generation !== request.current) return;
      setMyPapers(catalog.filter(paper => paper.uploader_id === user.id));
      setAvailablePapers(catalog);
      try {
        if (bookmarks.status === 'rejected') throw bookmarks.reason;
        const savedPaperIds = bookmarks.value;
        setBookmarkedPaperIds(new Set(savedPaperIds));
        setBookmarkError('');
      } catch (err) {
        setBookmarkedPaperIds(new Set());
        setBookmarkError(err instanceof Error ? err.message : 'Saved papers could not be loaded.');
      }
      try {
        const uploaderIds = [...new Set(catalog.map((paper) => paper.uploader_id))];
        const publicProfiles: Uploader[] = [];
        for (let offset=0; offset<uploaderIds.length; offset+=500) {
          const {data,error} = await supabase.rpc('paper_uploaders',{ids:uploaderIds.slice(offset,offset+500)});
          if (error) throw new Error('Uploader details unavailable.');
          publicProfiles.push(...(data || []));
        }
        if (generation !== request.current) return;
        setUploaderProfiles(Object.fromEntries(publicProfiles.map((student) => [student.id, student])));
        setUploaderError('');
      } catch (err) {
        if (generation !== request.current) return;
        setUploaderProfiles({});
        setUploaderError(err instanceof Error ? err.message : 'Uploader profiles could not be loaded.');
      }
    } catch (err) {
      if (generation !== request.current) return;
      if (adminPortal) {
        setAdminCollege('');
        setAvailablePapers([]);
        setMyPapers([]);
        setUploaderProfiles({});
      }
      setPageError(err instanceof Error ? err.message : 'Question papers could not be loaded.');
    } finally {
      if (generation === request.current) setLoading(false);
    }
  }, [user?.id, adminPortal]);

  useEffect(() => {
    void refresh();
    const reload = () => void refresh();
    if (adminPortal) window.addEventListener('focus',reload);
    return () => {
      request.current++;
      window.removeEventListener('focus',reload);
    };
  }, [refresh,adminPortal]);
  useEffect(() => { setLimit(24); }, [filters, activeHubView]);

  const recommended = useMemo(() => {
    const currentProfile = profile?.id === user?.id ? profile : null;
    const normalizeCollege = (value: string | null | undefined) => value?.trim().toLowerCase() || '';
    const college = normalizeCollege(currentProfile?.college_name);
    if (!college) return [];

    const department = String(filters.department ?? '').trim().toLocaleLowerCase();
    const semester = currentProfile?.semester?.trim().toLocaleLowerCase();
    const subject = String(filters.subject ?? '').trim().toLocaleLowerCase();
    const collegePapers = availablePapers.filter((paper) => normalizeCollege(paper.college_name) === college);
    const newestTimestamp = Math.max(0, ...collegePapers.map((paper) => new Date(paper.created_at).getTime()));
    return [...collegePapers].sort((a, b) => {
      const score = (paper: QuestionPaper) =>
        (department && (String(paper.department ?? '').trim()).toLocaleLowerCase() === department ? 10_000 : 0) +
        (semester && String(paper.semester ?? '').toLocaleLowerCase() === semester ? 100 : 0) +
        (subject && String(paper.subject ?? '').toLocaleLowerCase() === subject ? 1 : 0) +
        (newestTimestamp ? new Date(paper.created_at).getTime() / newestTimestamp : 0);
      return score(b) - score(a);
    }).slice(0, 6);
  }, [availablePapers, user?.id, profile, filters.department, filters.subject]);

  const options = useMemo(() => {
    const all: Record<string, string[]> = {};
    for (const field of paperFields) {
      const key = field.key === 'examYear' ? 'exam_year' : field.key === 'examType' ? 'exam_type' : field.key === 'college' ? 'college_name' : field.key;
      all[String(field.key)] = [...new Set(availablePapers.map((paper) => String((paper as unknown as Record<string, unknown>)[String(key)] ?? '')).filter(Boolean))].sort();
    }
    return all;
  }, [availablePapers]);

  const changeForm = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const resetUploadForm = () => {
    setUploadError('');
    setFile(null);
    setDepartmentSearch('');
    setSelectedDepartmentChoice('');
    setCustomDepartment('');
    setForm({
      title: '',
      university: '',
      department: '',
      semester: '',
      subject: '',
      examYear: String(new Date().getFullYear()),
      examType: '',
    });
  };

  const handleSelectDepartmentChoice = (choice: string) => {
    setSelectedDepartmentChoice(choice);
    if (choice === OTHER_DEPARTMENT_ID) {
      changeForm('department', customDepartment.trim());
    } else {
      setCustomDepartment('');
      changeForm('department', choice);
    }
  };

  const handleCustomDepartmentChange = (value: string) => {
    setCustomDepartment(value);
    changeForm('department', value.trim());
  };

  const savedPapers = useMemo(
    () => availablePapers.filter((paper) => bookmarkedPaperIds.has(paper.id)),
    [availablePapers, bookmarkedPaperIds]
  );

  const toggleBookmark = async (paper: QuestionPaper) => {
    if (!user) {
      setBookmarkError('Sign in to save question papers.');
      return;
    }
    const isSaved = bookmarkedPaperIds.has(paper.id);
    setBookmarkingPaperId(paper.id);
    setBookmarkError('');
    setBookmarkSuccess('');
    try {
      if (isSaved) {
        await removePaperBookmark(user.id, paper.id);
        setBookmarkedPaperIds((current) => {
          const next = new Set(current);
          next.delete(paper.id);
          return next;
        });
        setBookmarkSuccess('Paper removed from Saved Papers.');
      } else {
        await addPaperBookmark(user.id, paper.id);
        setBookmarkedPaperIds((current) => new Set(current).add(paper.id));
        setBookmarkSuccess('Paper saved successfully.');
      }
      try {
        setBookmarkedPaperIds(new Set(await listBookmarkedPaperIds(user.id)));
      } catch (err) {
        setBookmarkError(`Bookmark updated, but its saved status could not be refreshed. ${err instanceof Error ? err.message : ''}`);
      }
    } catch (err) {
      setBookmarkError(err instanceof Error ? err.message : 'Bookmark could not be updated.');
    } finally {
      setBookmarkingPaperId(null);
    }
  };

  const handleUpload = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setUploadError('');
    const resolvedDepartment = selectedDepartmentChoice === OTHER_DEPARTMENT_ID ? customDepartment.trim() : form.department.trim();
    if (!user) { setUploadError('Sign in before uploading a question paper.'); return; }
    if (!uploadCollege) { setUploadError(adminPortal ? 'Refresh your admin session.' : 'Add your college to your student profile before uploading.'); return; }
    if (!resolvedDepartment) { setUploadError('Select a department / branch or enter a custom department name.'); return; }
    if (!file) { setUploadError('Choose a PDF file to upload.'); return; }
    const fileError = validateQuestionPaperFile(file);
    if (fileError) { setUploadError(fileError); return; }
    setUploading(true);
    try {
      await uploadQuestionPaper(user.id, { ...form, examYear: Number(form.examYear) || new Date().getFullYear(), collegeName: uploadCollege, department: resolvedDepartment, file });
      setUploadOpen(false);
      setFile(null);
      setDepartmentSearch('');
      setSelectedDepartmentChoice('');
      setCustomDepartment('');
      setForm({ title: '', university: '', department: '', semester: '', subject: '', examYear: String(new Date().getFullYear()), examType: '' });
      await refresh();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const openPaper = async (paper: QuestionPaper, download = false) => {
    setActionError('');
    try {
      const url = await createQuestionPaperUrl(paper.storage_path, download);
      if (download) {
        const link = document.createElement('a');
        link.href = url;
        link.rel = 'noreferrer';
        link.download = paper.title + '.pdf';
        link.click();
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Paper could not be opened.');
    }
  };

  const confirmDelete = async () => {
    if (!paperToDelete || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      if (!user) return; await deleteQuestionPaper(user.id, paperToDelete);
      setDeleteSuccess('Question paper deleted.');
      setPaperToDelete(null);
      await refresh();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Deletion failed.');
    } finally {
      setDeleting(false);
    }
  };

  const renderPaperCard = (paper: QuestionPaper) => {
    const canDelete = Boolean(user && paper.uploader_id === user.id);
    const isSaved = bookmarkedPaperIds.has(paper.id);
    const uploader = uploaderProfiles[paper.uploader_id];
    const uploaderName = uploader?.display_name || 'Community member';
    const label = uploader?.account_role === 'admin' ? 'Admin Uploaded' : uploader?.account_role === 'student' ? 'Student Uploaded' : '';
    const uploaderCollege = paper.college_name || 'College not listed';
    return (
      <article key={paper.id} className="flex flex-col justify-between rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
              <FileText className="w-3.5 h-3.5" />{paper.exam_type} · {paper.exam_year}
            </div>
            <div className="flex items-center gap-1">
              <button type="button" disabled={bookmarkingPaperId === paper.id} onClick={() => void toggleBookmark(paper)} aria-label={isSaved ? `Remove bookmark for ${paper.title}` : `Bookmark ${paper.title}`} className={isSaved ? 'rounded-lg p-1.5 text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 transition-colors' : 'rounded-lg p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800 transition-colors'}>
                <Bookmark className={isSaved ? 'w-4 h-4 fill-current' : 'w-4 h-4'} />
              </button>
              {canDelete && (
                <button type="button" onClick={() => { setDeleteError(''); setPaperToDelete(paper); }} aria-label={`Delete ${paper.title}`} className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors">
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <h3 className="mt-3 text-base font-bold text-slate-900 dark:text-white">{paper.title}</h3>
          <p className="mt-1 text-sm font-medium text-indigo-600 dark:text-indigo-400">{paper.subject}</p>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{paper.department} · {paper.semester}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{paper.college_name || 'College not listed'} · {paper.university}</p>
          <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">Uploaded by <span className="font-semibold text-slate-700 dark:text-slate-200">{uploaderName}</span> · {uploaderCollege}</p>
          {label && <span className="inline-block mt-2 rounded-full bg-indigo-500/10 px-2 py-1 text-xs font-medium">{label}</span>}
        </div>
        <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-400">{((paper as unknown as { file_size_bytes?: number }).file_size_bytes ?? 0) ? `${(((paper as unknown as { file_size_bytes?: number }).file_size_bytes ?? 0) / (1024 * 1024)).toFixed(2)} MB` : 'PDF'}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void openPaper(paper)}>View PDF</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void openPaper(paper,true)}>Download</Button>
        </div>
      </article>
    );
  };

  const renderSection = (title: string, items: QuestionPaper[]) => (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">{title}</h2>
        <span className="text-xs font-semibold text-slate-500">{items.length} {items.length === 1 ? 'paper' : 'papers'}</span>
      </div>
      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">No question papers match the selected filters yet.</div>
      ) : <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">{items.slice(0, limit).map(renderPaperCard)}</div>}
      {items.length > limit && <Button variant="outline" onClick={() => setLimit(n => n + 24)}>Show more papers</Button>}
    </section>
  );

  return <div className="space-y-6">
    <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
      <div>
        <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400"><FolderOpen className="w-4 h-4" />Question Paper Hub</div>
        <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">Question Paper Hub</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">Browse previous exam papers by department, semester, subject, exam year, or college.</p>
      </div>
      <Button type="button" leftIcon={<Plus className="w-4 h-4" />} onClick={() => { resetUploadForm(); setUploadOpen(true); }}>Upload paper</Button>
    </header>

    <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900 p-1">
      <button type="button" onClick={() => setActiveHubView('explore')} className={activeHubView === 'explore' ? 'rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-2xs' : 'rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'}>Explore Papers</button>
      <button type="button" onClick={() => setActiveHubView('saved')} className={activeHubView === 'saved' ? 'rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-2xs' : 'rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'}>Saved Papers ({savedPapers.length})</button>
    </div>

    {pageError && <Alert variant="error" title="Unable to load hub">{pageError}</Alert>}
    {actionError && <Alert variant="error" title="Action failed">{actionError}</Alert>}
    {deleteSuccess && <Alert variant="success" title="Removed">{deleteSuccess}</Alert>}
    {bookmarkError && <Alert variant="error" title="Saved papers notice">{bookmarkError}</Alert>}
    {bookmarkSuccess && <Alert variant="success" title="Bookmarks updated">{bookmarkSuccess}</Alert>}
    {uploaderError && <Alert variant="warning" title="Uploader details notice">{uploaderError}</Alert>}

    {activeHubView === 'saved' ? (
      loading ? <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center text-sm text-slate-500">Loading saved papers...</div> : renderSection('Saved Papers', savedPapers)
    ) : <>
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          {paperFields.map((field) => (
            <label key={String(field.key)} className="block text-left">
              <span className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">{field.label}</span>
              <select value={filters[field.key]} onChange={(event) => setFilters((current: QuestionPaperFilters) => ({ ...current, [String(field.key)]: event.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 py-2 px-3">
                <option value="">All {field.label.toLowerCase()}s</option>
                {(options[String(field.key)] || []).map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <input type="search" aria-label="Search question papers" placeholder="Search question papers" value={filters.search} onChange={e=>setFilters({...filters,search:e.target.value})} className="min-w-0 flex-1 rounded-xl border p-2 dark:bg-slate-800"/>
          <Button type="button" size="sm" variant="ghost" onClick={() => setFilters(emptyFilters)}>Reset filters</Button>
        </div>
      </section>

      {loading ? <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center text-sm text-slate-500">Loading question papers...</div> : <>
        {renderSection('Recommended for You', recommended)}
        {renderSection('All Question Papers', papers)}
      </>}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">My Uploads</h2>
          <span className="text-xs font-semibold text-slate-500">{myPapers.length} {myPapers.length === 1 ? 'paper' : 'papers'}</span>
        </div>
        {myPapers.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">You have not uploaded any question papers yet.</div>
        ) : <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">{myPapers.map(renderPaperCard)}</div>}
      </section>
    </>}

    <Modal isOpen={uploadOpen} onClose={() => { if (!uploading) { resetUploadForm(); setUploadOpen(false); } }} title="Upload a question paper" description={uploadCollege ? `College will be saved as ${uploadCollege}.` : 'A college is required.'} maxWidth="xl">
      <form className="space-y-4" onSubmit={(event) => void handleUpload(event)}>
        {uploadError && <Alert variant="error" title="Upload failed">{uploadError}</Alert>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Title" required value={form.title} onChange={(event) => changeForm('title', event.target.value)} maxLength={180} />
          <Input label="University" required value={form.university} onChange={(event) => changeForm('university', event.target.value)} maxLength={180} />
          <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 p-3 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Department / Branch <span className="text-rose-500">*</span></span>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={departmentSearch}
                  onChange={(event) => setDepartmentSearch(event.target.value)}
                  placeholder="Search BT, ECE, ECS, Biotech..."
                  aria-label="Search department or branch"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <select
              required
              value={selectedDepartmentChoice}
              onChange={(event) => handleSelectDepartmentChoice(event.target.value)}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 py-2.5 px-3"
            >
              <option value="" disabled>Select department / branch</option>
              {filteredDepartments.map((department) => (
                <option key={department.id} value={department.name}>{department.name}</option>
              ))}
              <option value={OTHER_DEPARTMENT_ID}>{OTHER_DEPARTMENT_LABEL}</option>
            </select>
            {selectedDepartmentChoice === OTHER_DEPARTMENT_ID && (
              <Input
                label="Custom Department / Branch Name"
                required
                value={customDepartment}
                onChange={(event) => handleCustomDepartmentChange(event.target.value)}
                placeholder="e.g. Biotechnology (BT), Electronics & Computer Science (ECS)"
                maxLength={140}
              />
            )}
          </div>
          <label className="w-full text-left"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Semester <span className="text-rose-500">*</span></span><select required value={form.semester} onChange={(event) => changeForm('semester', event.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 py-2.5 px-3"><option value="" disabled>Select semester</option>{semesters.map((semester) => <option key={semester} value={semester}>{semester}</option>)}</select></label>
          <Input label="Subject" required value={form.subject} onChange={(event) => changeForm('subject', event.target.value)} maxLength={160} />
          <Input label="Exam Year" required type="number" min="1900" max="2100" value={form.examYear} onChange={(event) => changeForm('examYear', event.target.value)} />
          <label className="w-full text-left"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Exam Type <span className="text-rose-500">*</span></span><select required value={form.examType} onChange={(event) => changeForm('examType', event.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 py-2.5 px-3"><option value="">Select exam type</option>{examTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
          <label className="w-full text-left"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Question paper PDF <span className="text-rose-500">*</span></span><span className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"><UploadCloud className="w-4 h-4 text-indigo-500 shrink-0" /><input required type="file" accept="application/pdf,.pdf" onChange={(event) => { const selected = event.target.files?.[0] || null; setFile(selected); setUploadError(selected ? validateQuestionPaperFile(selected) || '' : ''); }} className="min-w-0 w-full text-xs text-slate-600 dark:text-slate-300 file:mr-2 file:border-0 file:bg-transparent" /></span><span className="mt-1 block text-[11px] text-slate-500">PDF, maximum 15 MB.</span></label>
        </div>
        <div className="flex justify-end gap-2 pt-2"><Button type="button" variant="outline" disabled={uploading} onClick={() => { resetUploadForm(); setUploadOpen(false); }}>Cancel</Button><Button type="submit" isLoading={uploading}>Upload paper</Button></div>
      </form>
    </Modal>

    <Modal isOpen={Boolean(paperToDelete)} onClose={() => !deleting && setPaperToDelete(null)} title="Delete this question paper?" description="The PDF will be permanently removed from Storage, and its paper record will be deleted." maxWidth="sm">
      {paperToDelete && <div className="space-y-4">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">{paperToDelete.title}</p>
        {deleteError && <Alert variant="error" title="Deletion incomplete">{deleteError}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={deleting} onClick={() => setPaperToDelete(null)}>Cancel</Button>
          <Button type="button" variant="danger" isLoading={deleting} leftIcon={<Trash2 className="w-4 h-4" />} onClick={() => void confirmDelete()}>Delete paper</Button>
        </div>
      </div>}
    </Modal>
  </div>;
};
