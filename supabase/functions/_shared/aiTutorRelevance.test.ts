import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTutorQuestionRelevance,
  TUTOR_SCOPE_RESPONSES,
} from './aiTutorRelevance.ts';

test('AI Tutor Relevance Classifier — Irrelevant Questions Detection & Redirects', async (t) => {
  await t.test('1. Detects question paper requests and redirects to Question Papers section', () => {
    const examples = [
      'I have my exams tomorrow. Can I get previous question papers?',
      'Where can I find previous-year question papers?',
      'Can you give me previous question papers for DBMS?',
      'Download PYQs for 3rd semester CSE',
      'Do you have model question papers for mathematics?',
      'Solved papers for computer networks',
      'Where are the past year question papers?',
      'I am looking for old question papers',
    ];

    for (const query of examples) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, false, `Expected "${query}" to be flagged as irrelevant`);
      assert.equal(result.category, 'question_papers');
      assert.equal(result.redirectTarget, '/question-papers');
      assert.ok(result.responseMessage?.includes('Question Papers'));
    }
  });

  await t.test('2. Detects profile and account update requests and redirects to Profile section', () => {
    const examples = [
      'How do I update my profile?',
      'Where can I change my USN?',
      'How do I edit my profile?',
      'How can I update my semester and department?',
      'How do I change my college name or password?',
      'Where do I change my avatar?',
      'How to modify my account details',
    ];

    for (const query of examples) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, false, `Expected "${query}" to be flagged as irrelevant`);
      assert.equal(result.category, 'profile_management');
      assert.equal(result.redirectTarget, '/profile');
      assert.ok(result.responseMessage?.includes('Profile'));
    }
  });

  await t.test('3. Detects Live Quiz Arena requests and redirects to Live Quiz Arena', () => {
    const examples = [
      'How do I join the live quiz arena?',
      'Where do I enter the live quiz code?',
      'Where can I input the live quiz code?',
      'How to join live quiz?',
      'When is the next live quiz competition?',
      'What is my arena quiz code?',
    ];

    for (const query of examples) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, false, `Expected "${query}" to be flagged as irrelevant`);
      assert.equal(result.category, 'live_quiz_arena');
      assert.equal(result.redirectTarget, '/live-quiz-arena');
      assert.ok(result.responseMessage?.includes('Live Quiz Arena'));
    }
  });

  await t.test('4. Detects admin contact and administrative support requests', () => {
    const examples = [
      'How do I contact the admin?',
      'Who is the administrator?',
      'Can I reach out to college admin for approval?',
      'Contact helpdesk',
      'How to contact the college operator?',
      'Administrator contact details please',
    ];

    for (const query of examples) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, false, `Expected "${query}" to be flagged as irrelevant`);
      assert.equal(result.category, 'admin_support');
      assert.ok(result.responseMessage?.includes('administrator'));
    }
  });

  await t.test('5. Detects casual chit-chat, jokes, weather, and off-topic queries', () => {
    const examples = [
      'Can you tell me a joke?',
      'Tell me a joke',
      'What is the weather today?',
      'What is the weather in Bangalore?',
      'How is the weather outside?',
      'Who won the cricket match yesterday?',
      'Recommend a good movie to watch',
      'Sing a song for me',
      'Are you a robot or a human?',
      'What are your hobbies?',
      'Make me laugh',
    ];

    for (const query of examples) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, false, `Expected "${query}" to be flagged as irrelevant`);
      assert.equal(result.category, 'casual_off_topic');
      assert.ok(result.responseMessage?.includes('outside the scope'));
    }
  });
});

test('AI Tutor Relevance Classifier — Preserves All Valid Academic Questions', async (t) => {
  await t.test('1. Core academic definitions, explanations, and concepts are preserved', () => {
    const academicQueries = [
      "Explain Dijkstra's algorithm step by step",
      'What is the difference between TCP and UDP?',
      'How does backpropagation work in neural networks?',
      'Define encapsulation and abstraction in object-oriented programming',
      'Derive the time complexity of quicksort in the worst case',
      'Solve this linear equation: 3x + 12 = 45',
      'How does virtual memory paging work in operating systems?',
      'Explain normal forms 1NF, 2NF, and 3NF in DBMS',
    ];

    for (const query of academicQueries) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, true, `Expected valid academic query "${query}" to pass as relevant`);
    }
  });

  await t.test('2. Requests for examples, analogies, and practical applications are preserved', () => {
    const exampleQueries = [
      'Can you give me a real-world example of polymorphism in Java?',
      'Give me an analogy to understand stack vs queue',
      'Write a Python function to reverse a singly linked list',
      'Show an example of a deadlock condition with 2 threads',
      'Provide an example calculation for PageRank',
    ];

    for (const query of exampleQueries) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, true, `Expected example query "${query}" to pass as relevant`);
    }
  });

  await t.test('3. Follow-up and contextual questions are preserved', () => {
    const followUps = [
      'Why is that?',
      'Can you explain step 2 again in simpler terms?',
      'What happens if the input array is already sorted?',
      'Does this also apply to directed acyclic graphs?',
      'Can you elaborate on the second point?',
      'What about space complexity?',
      'Is there an O(1) auxiliary space approach?',
    ];

    for (const query of followUps) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, true, `Expected follow-up "${query}" to pass as relevant`);
    }
  });

  await t.test('4. Subject-specific exam prep and important topics are preserved', () => {
    const examPrepQueries = [
      'What are the most important topics in DBMS for my semester exam?',
      'How should I prepare for unit 3 of operating systems?',
      'Important questions to practice for trees and graphs',
      'What key concepts should I review for the upcoming data structures test?',
    ];

    for (const query of examPrepQueries) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, true, `Expected exam prep query "${query}" to pass as relevant`);
    }
  });

  await t.test('5. Academic terms containing words like "profile", "weather", "admin", "quiz" are preserved', () => {
    const technicalQueries = [
      'What is the velocity profile in laminar fluid flow?',
      'Explain aerodynamic profile and camber in aeronautics',
      'Describe the chemical weathering of silicate rocks in geology',
      'Explain the role and privileges of a database administrator in PostgreSQL',
      'Quiz me on CPU scheduling algorithms',
    ];

    for (const query of technicalQueries) {
      const result = classifyTutorQuestionRelevance(query);
      assert.equal(result.isRelevant, true, `Expected technical query "${query}" to pass as relevant`);
    }
  });

  await t.test('4. Casual greetings and thanks return casual_greeting while follow-ups stay relevant', () => {
    for (const greeting of ['Hello', 'Hi', 'Good morning', 'Hello, can you help me?', 'Thank you.']) {
      const result = classifyTutorQuestionRelevance(greeting);
      assert.equal(result.isRelevant, false, `Expected "${greeting}" not to trigger PDF RAG`);
      assert.equal(result.category, 'casual_greeting', `Expected "${greeting}" category to be casual_greeting`);
    }

    for (const followUp of ['What is a linked list?', 'Explain that again.', 'Can you give me another example?']) {
      const result = classifyTutorQuestionRelevance(followUp);
      assert.equal(result.isRelevant, true, `Expected "${followUp}" to remain relevant`);
    }
  });
});
