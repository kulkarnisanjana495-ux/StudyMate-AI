export interface AptitudeTopic {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  introduction: string;
  concepts: string;
  formulas: string;
  methods: string;
  shortcut: string;
  examplePrompt: string;
  exampleSteps: string[];
  exampleAnswer?: string;
  commonMistakes: string;
  placementTip: string;
}
export interface AptitudeCategory {
  id: string;
  name: string;
  description: string;
  topics: AptitudeTopic[];
}
