export interface QuestionPaper {
  id: string;
  title: string;
  university: string;
  college_name: string;
  department: string;
  semester: string;
  subject: string;
  exam_year: number;
  exam_type: string;
  storage_path: string;
  uploader_id: string;
  created_at: string;
  updated_at: string;
}

export interface QuestionPaperFilters {
  search: string;
  college: string;
  university: string;
  department: string;
  semester: string;
  subject: string;
  examYear: string;
  examType: string;
}

export interface NewQuestionPaper {
  title: string;
  university: string;
  collegeName: string;
  department: string;
  semester: string;
  subject: string;
  examYear: number;
  examType: string;
  file: File;
}

export const QUESTION_PAPER_BUCKET = 'question-papers';
export const MAX_QUESTION_PAPER_SIZE = 15 * 1024 * 1024;
