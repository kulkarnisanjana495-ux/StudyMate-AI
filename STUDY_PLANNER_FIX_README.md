# StudyMate AI Study Planner — targeted replacement patch

Back up your current project first. Extract this ZIP into the project root, preserving the src/ and api/ directories. Replace only the listed files. Keep your existing .env, database and other modules. No migration or deployment is required for local testing.

Run npm run dev, then test an uploaded timetable with mixed difficulty and preparation levels. Run npm test, npm run lint and npm run build before deploying.

Changes: 3.5-second AI request budget, 4-second fallback, weighted 15-minute allocation, minimum-session reservation, late-day shortening, preference validation, history protection, and 105-minute schema support. Existing exam-minus-two deadline and daily limits retained. When the current day cannot fit minimum sessions, the UI starts tomorrow only if every otherwise eligible exam still has a preparation date. The existing 200-second workflow budget remains as a legacy outer bound, not a measured response time.

Verification: core TypeScript compiled with available tsc; standalone Node assertions passed for coverage, priority minutes, schedule validation, late-day pair, invalid preference, and timeout fallback. Full Vite/Vitest suite and live NVIDIA/Groq/Supabase were not run. The archive contains Windows dependencies and the environment lacks the matching installed Linux project dependencies. No live API keys were used. Existing database persistence is not atomic across rows and remains unchanged. Extremely tight deadlines may still prevent full coverage; no invalid schedule is intentionally saved.

Files replaced:
- api/generate-study-plan.ts
- api/studyPlanGroqRequest.ts
- src/lib/examPreparation.ts
- src/lib/studyPlanGenerationFlow.test.ts
- src/lib/studyPlanGenerationFlow.ts
- src/lib/studyScheduler.test.ts
- src/lib/studyScheduler.ts
- src/pages/ExamPreparationPage.tsx
