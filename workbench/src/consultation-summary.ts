type Answer = { ticket: string; speaker: { name: string }; status: string; text?: string; evidence?: unknown[] };

/** The header, context pane and mention menu must describe the same project-scoped roster. */
export function availableConsultants<T extends { id: string; activeProjects: readonly string[] }>(
  agents: readonly T[], project: { id: string; mayDispatch: boolean }, registered?: readonly string[],
): T[] {
  if (!project.mayDispatch || !registered?.length) return [];
  return agents.filter(agent => registered.includes(agent.id) && agent.activeProjects.includes(project.id));
}

/** Only compare explicit statements. A shared number, similar wording or an absent reply is not agreement. */
export function compareAnswers(answers: Answer[]) {
  const readable = answers.filter(row => row.status === 'answered' && row.text?.trim());
  const counts = new Map<string, number>();
  const explicit = new Map<string, Set<string>>();
  const quotes = readable.map(row => {
    const sentences = row.text!.split(/[。；\n]/).map(line => line.trim().replace(/^[#>*\-\s]+/, '')).filter(Boolean);
    for (const line of new Set(sentences)) {
      if (line.length >= 5 && !/^https?:/.test(line)) counts.set(line, (counts.get(line) ?? 0) + 1);
      const match = line.match(/^(\d{2,4}\s*px|[^：:]{2,26})\s*[：:]\s*(通过|未通过|不通过|失败|合格|不合格|是|否)\s*$/i);
      if (match) {
        const key = match[1]!.replace(/\s/g, '').toLowerCase();
        const values = explicit.get(key) ?? new Set<string>();
        values.add(['通过', '合格', '是'].includes(match[2]!) ? 'positive' : 'negative');
        explicit.set(key, values);
      }
    }
    return { name: row.speaker.name, excerpt: sentences.find(s => !/^https?:/.test(s)) ?? sentences[0],
      ticket: row.ticket, sources: row.evidence?.length ?? 0 };
  });
  return {
    quotes,
    common: readable.length === answers.length && readable.length > 1
      ? [...counts].filter(([, count]) => count === answers.length).map(([line]) => line) : [],
    conflicts: [...explicit].filter(([, values]) => values.size > 1).map(([label]) => label),
    pending: answers.filter(row => !readable.includes(row)).map(row => row.speaker.name),
  };
}
