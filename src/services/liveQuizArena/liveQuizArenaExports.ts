import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { LiveQuizResultRow } from './liveQuizArenaService';
import { sortLiveQuizResults, type LiveQuizResultSort } from './liveQuizArenaResultSorting';

function fileSafeName(value: string): string {
  return value.trim().replace(/[^a-z0-9-_]+/gi, '_').replace(/^_+|_+$/g, '') || 'quiz';
}

function displayTime(milliseconds: number | null): string {
  if (milliseconds === null) return '—';
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function exportRows(results: LiveQuizResultRow[]) {
  return results.map((result) => ({
    Rank: result.rank ?? '',
    USN: result.usn,
    Name: result.name,
    Department: result.department,
    Year: result.year_of_study,
    Branch: result.branch,
    Division: result.division,
    Progress: `${result.answered_count}/${result.question_count}`,
    'Original Score': result.original_score ?? result.marks_obtained ?? '',
    'Violation Deduction': result.penalty_marks ?? 0,
    'Marks Obtained': result.marks_obtained ?? '',
    'Total Marks': result.total_marks,
    Accuracy: result.accuracy_percentage === null ? '' : `${result.accuracy_percentage}%`,
    'Time Taken': displayTime(result.time_taken_ms),
    'Submission Status': result.submission_status.replace('_', ' '),
  }));
}

export async function exportLiveQuizResultsExcel(
  title: string,
  results: LiveQuizResultRow[],
  sort: LiveQuizResultSort,
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'StudyMate AI Live Quiz Arena';
  workbook.subject = 'Quiz assessment results';
  const worksheet = workbook.addWorksheet(sort === 'usn' ? 'USN order' : 'Rank order');
  const rows = exportRows(sortLiveQuizResults(results, sort));
  worksheet.columns = Object.keys(rows[0] || {
    Rank: '',
    USN: '',
    Name: '',
    Department: '',
    Year: '',
    Branch: '',
    Division: '',
    Progress: '',
    'Original Score': '',
    'Violation Deduction': '',
    'Marks Obtained': '',
    'Total Marks': '',
    Accuracy: '',
    'Time Taken': '',
    'Submission Status': '',
  }).map((header) => ({
    header,
    key: header,
    width: Math.max(12, Math.min(28, header.length + 4)),
  }));
  worksheet.addRows(rows);
  worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3730A3' } };
  worksheet.views = [{ state: 'frozen', ySplit: 1 }];

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadBlob(blob, `${fileSafeName(title)}_${sort}_results.xlsx`);
}

export function exportLiveQuizResultsPdf(
  title: string,
  results: LiveQuizResultRow[],
  sort: LiveQuizResultSort,
): void {
  const document = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  document.setFontSize(15);
  document.text(`${title} — Results (${sort === 'usn' ? 'USN order' : 'rank order'})`, 12, 14);
  autoTable(document, {
    startY: 20,
    head: [[
      'Rank',
      'USN',
      'Student',
      'Department',
      'Year',
      'Branch',
      'Division',
      'Progress',
      'Orig Score',
      'Deduction',
      'Marks',
      'Total',
      'Accuracy',
      'Time',
      'Status',
    ]],
    body: sortLiveQuizResults(results, sort).map((result) => [
      result.rank ?? '—',
      result.usn,
      result.name,
      result.department,
      result.year_of_study,
      result.branch,
      result.division,
      `${result.answered_count}/${result.question_count}`,
      result.original_score ?? result.marks_obtained ?? '—',
      result.penalty_marks ?? 0,
      result.marks_obtained ?? '—',
      result.total_marks,
      result.accuracy_percentage === null ? '—' : `${result.accuracy_percentage}%`,
      displayTime(result.time_taken_ms),
      result.submission_status.replace('_', ' '),
    ]),
    styles: { fontSize: 7, cellPadding: 1.5, overflow: 'linebreak' },
    headStyles: { fillColor: [55, 48, 163] },
    margin: { left: 8, right: 8 },
    horizontalPageBreak: true,
    horizontalPageBreakRepeat: [0, 1, 2],
  });
  document.save(`${fileSafeName(title)}_${sort}_results.pdf`);
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
