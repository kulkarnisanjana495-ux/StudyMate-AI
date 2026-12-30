import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TutorCitationInspectorModal } from '../../components/aiTutor/TutorCitationInspectorModal';

test('TutorCitationInspectorModal renders PDF page, printed textbook page badge, verified claims, and supporting passage', () => {
  const html = renderToStaticMarkup(
    React.createElement(TutorCitationInspectorModal, {
      isOpen: true,
      onClose: () => {},
      userId: 'user-1',
      document: {
        id: 'doc-1',
        user_id: 'user-1',
        title: 'Air Pollution Control Textbook',
        storage_path: 'user-1/air.pdf',
        status: 'ready',
        page_count: 20,
        error_message: null,
        created_at: '2026-12-05T10:00:00.000Z',
      },
      message: {
        id: 'msg-1',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'assistant',
        content: 'Wet limestone scrubbing absorbs SO2 into slurry (p14).',
        source_pages: [14, 19],
        source_citations: [
          {
            page_number: 14,
            printed_page: '3',
            chunk_index: 4,
            heading: '3.1 Absorption of Gaseous Pollutants',
            excerpt: 'Absorption transfers soluble gases such as SO2 into calcium carbonate slurry inside packed towers.',
            supported_claims: ['Wet limestone scrubbing absorbs SO2 into slurry.'],
            verification_status: 'verified',
            confidence: 0.92,
          },
          {
            page_number: 19,
            printed_page: '8',
            chunk_index: 9,
            heading: '3.6 Thermal Combustion',
            excerpt: 'Thermal oxidation converts CO and VOCs to CO2 at 750 C.',
            supported_claims: ['Combustion oxidizes CO and VOCs.'],
            verification_status: 'verified',
            confidence: 0.88,
          },
        ],
        marks_requested: '5 marks',
        created_at: '2026-12-05T10:01:00.000Z',
      },
      activePage: 14,
      onSelectPage: () => {},
    }),
  );

  assert.match(html, /Air Pollution Control Textbook/);
  assert.match(html, /PDF Page 14/);
  assert.match(html, /Printed Book Page 3/);
  assert.match(html, /Supporting Extracted Passage/);
  assert.match(html, /Original PDF Page Preview/);
  assert.match(html, /Chunk c4/);
  assert.match(html, /Absorption transfers soluble gases such as SO2/);
  assert.match(html, /Wet limestone scrubbing absorbs SO2 into slurry\./);
  assert.match(html, /p19/);
});
