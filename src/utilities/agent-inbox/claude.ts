// Shared with the Node helper. Only the paired browser chooses values. The
// helper reconstructs the host's answer from the original local questions.
interface Question {
  question: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}
export type Selection = number[] | string;

function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function claudeQuestions(input: { questions?: unknown; answers?: unknown }): Question[] {
  const list = input.questions;
  if (!Array.isArray(list) || !list.length || list.length > 4 || input.answers !== undefined)
    throw new Error("Unsupported question. Answer in Claude Code.");
  const seen = new Set<string>();
  for (const q of list) {
    if (
      !validText(q?.question) ||
      seen.has(q.question) ||
      (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean") ||
      !Array.isArray(q.options) ||
      q.options.length < 2 ||
      q.options.length > 4
    )
      throw new Error("Unsupported question. Answer in Claude Code.");
    seen.add(q.question);
    const labels = new Set<string>();
    for (const option of q.options) {
      if (
        !validText(option?.label) ||
        labels.has(option.label) ||
        (q.multiSelect && option.label.includes(",")) ||
        (option.description !== undefined && typeof option.description !== "string")
      )
        throw new Error("Unsupported option. Answer in Claude Code.");
      labels.add(option.label);
    }
  }
  return list;
}

export function claudeAnswers(questions: Question[], selections: Selection[]) {
  if (!Array.isArray(selections) || selections.length !== questions.length)
    throw new Error("Answer each question.");
  return Object.fromEntries(
    questions.map((q, index) => {
      const value = selections[index];
      if (typeof value === "string") {
        if (!validText(value) || value !== value.trim() || new TextEncoder().encode(value).length > 240)
          throw new Error("Enter a short answer for each question.");
        return [q.question, value];
      }
      if (
        !Array.isArray(value) ||
        !value.length ||
        (!q.multiSelect && value.length !== 1) ||
        value.some(
          (i, n) => !Number.isInteger(i) || i < 0 || i >= q.options.length || (n && i <= value[n - 1]),
        )
      )
        throw new Error("Select an answer for each question.");
      return [q.question, value.map((i) => q.options[i].label).join(", ")];
    }),
  );
}
