const MAX_ENTRIES = 24;
const MAX_BYTES = 56 * 1024;
const encoder = new TextEncoder();
const commonWords = new Set(['hotteai', 'eigene', 'datei', 'funktion', 'entwickle', 'pruefe', 'prüfe', 'ändere', 'verbessere']);

export const MAX_FEEDBACK_LENGTH = 1200;

export function lessonFromJob(job, sanitize) {
  const clean = (text, limit) => sanitize(typeof text === 'string' ? text : '').trim().slice(0, limit);
  return {
    id: job.id,
    task: clean(job.task, 600),
    summary: clean(job.summary, 800),
    plan: job.plan.slice(-5).map(step => clean(step, 200)),
    feedback: clean(job.feedback, MAX_FEEDBACK_LENGTH),
    version: clean(job.base?.version, 40),
    paths: job.changes.slice(0, 12).map(change => clean(change.path, 200)),
    testStatus: job.test?.status || "not_run",
    qualityStatus: job.qualityReview?.failed ? "failed" : job.qualityReview?.cursor >= job.changes.length && job.changes.length ? "reviewed" : "unknown",
    qualityFindings: (job.qualityFindings || []).slice(-3).map(item => clean(item, 400)),
    failures: (job.testFailures || []).slice(-3),
    updated: job.updatedAt,
    sha: job.test?.sha || ""
  };
}

export function addLesson(entries, lesson) {
  const next = [lesson, ...entries.filter(entry => entry.id !== lesson.id)].slice(0, MAX_ENTRIES);
  while (encoder.encode(JSON.stringify(next)).length > MAX_BYTES) next.pop();
  return next;
}

function words(value) {
  return new Set((value.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu) || [])
    .filter(word => !commonWords.has(word)));
}

export function relevantLessons(entries, task, jobId) {
  const query = task.toLowerCase();
  const topics = words(task);
  return entries.filter(entry => entry.id !== jobId).map(entry => {
    const known = words([entry.task, ...entry.paths, entry.summary, entry.feedback, ...(entry.qualityFindings || [])].join(' '));
    const hits = [...topics].filter(word => known.has(word)).length;
    const exact = entry.paths.some(path => path && query.includes(path.toLowerCase()));
    return {entry, score: hits + (exact ? 4 : 0) + (hits || exact ? Number(Boolean(entry.feedback)) + Number(entry.qualityStatus === "failed") : 0)};
  }).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || (b.entry.testStatus === 'passed') - (a.entry.testStatus === 'passed'))
    .slice(0, 3).map(({entry}) => entry);
}
