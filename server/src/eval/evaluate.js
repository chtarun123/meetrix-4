import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePastedTranscript } from '../utils/normalizeTranscript.js';
import { buildDraftReport } from '../services/ai/agents.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const datasetPath = path.join(__dirname, 'dataset.json');
const outputPath = path.join(__dirname, 'last_eval_report.json');

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'after', 'before',
  'have', 'has', 'had', 'will', 'would', 'could', 'should', 'were', 'was', 'are', 'been',
  'our', 'your', 'not', 'but', 'can', 'may', 'yet', 'all', 'any', 'out', 'now', 'new', 'old',
  'to', 'of', 'in', 'on', 'at', 'by', 'is', 'it', 'we', 'as', 'be', 'an', 'or', 'if', 'up'
]);

function stem(w) {
  return w.replace(/(ing|ed|es|s)$/i, '');
}

function tokenize(text = '') {
  return new Set(
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 2 && !STOPWORDS.has(w))
      .map(stem)
  );
}

function matchScore(a, b) {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared++;
  }
  const containment = shared / Math.min(ta.size, tb.size);
  const jaccard = shared / (ta.size + tb.size - shared);
  return Math.max(containment * 0.75 + jaccard * 0.25, jaccard);
}

function greedyMatch(goldItems, predItems, textFn, threshold = 0.42) {
  const usedPred = new Set();
  const pairs = [];
  const fn = [];

  for (const g of goldItems) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < predItems.length; i++) {
      if (usedPred.has(i)) continue;
      const score = matchScore(textFn(g), textFn(predItems[i]));
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestScore >= threshold) {
      usedPred.add(bestIdx);
      pairs.push({ gold: g, pred: predItems[bestIdx], score: Number(bestScore.toFixed(2)) });
    } else {
      fn.push(g);
    }
  }

  const fp = predItems.filter((_, i) => !usedPred.has(i));
  return { tp: pairs.length, fp: fp.length, fn: fn.length, pairs, unmatchedGold: fn, extraPred: fp };
}

function prf(tp, fp, fn) {
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    tp,
    fp,
    fn,
    precision: Number(precision.toFixed(3)),
    recall: Number(recall.toFixed(3)),
    f1: Number(f1.toFixed(3))
  };
}

function pct(n) {
  return `${(n * 100).toFixed(1)}%`;
}

function ownersMatch(goldOwner, predOwner) {
  const g = String(goldOwner || '').trim().toLowerCase();
  const p = String(predOwner || '').trim().toLowerCase();
  if (!g && !p) return true;
  if (!g || !p) return false;
  return p === g || p.includes(g) || g.includes(p);
}

function deadlinesMatch(gold, pred) {
  if (!gold.deadline && !gold.due_date && !pred.deadline && !pred.due_date) return true;
  if ((!gold.deadline && !gold.due_date) !== (!pred.deadline && !pred.due_date)) return false;
  if (gold.due_date && pred.due_date && gold.due_date === pred.due_date) return true;
  return matchScore(gold.deadline || '', pred.deadline || '') >= 0.45;
}

const dataset = JSON.parse(await fs.readFile(datasetPath, 'utf8'));
const delayMs = Number(process.env.EVAL_DELAY_MS ?? 22000);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
console.log(`Evaluating Meetrix extraction on ${dataset.length} gold-annotated transcripts (spacing=${delayMs}ms to respect free-tier RPM)...\n`);

const totals = {
  decisions: { tp: 0, fp: 0, fn: 0, statusCorrect: 0, statusTotal: 0 },
  actionItems: { tp: 0, fp: 0, fn: 0 },
  unresolved: { tp: 0, fp: 0, fn: 0 },
  owners: { match: 0, total: 0, nullGold: 0, nullCorrect: 0 },
  deadlines: { match: 0, total: 0, nullGold: 0, nullCorrect: 0 },
  evidence: { valid: 0, total: 0 }
};

const perSample = [];

for (let sampleIdx = 0; sampleIdx < dataset.length; sampleIdx++) {
  const sample = dataset[sampleIdx];
  if (sampleIdx > 0 && delayMs > 0) await sleep(delayMs);
  const { segments, speakers } = parsePastedTranscript(sample.transcript);
  const validSegIds = new Set(segments.map(s => s.id));
  const refDate = new Date(`${sample.referenceDate}T00:00:00.000Z`);

  const report = await buildDraftReport(segments, speakers, '', { referenceDate: refDate });

  const decMatch = greedyMatch(sample.gold.decisions, report.decisions || [], x => x.decision);
  const actMatch = greedyMatch(sample.gold.actionItems, report.actionItems || [], x => x.task);
  const unresMatch = greedyMatch(sample.gold.unresolvedPoints, report.unresolvedPoints || [], x => x.point, 0.35);

  totals.decisions.tp += decMatch.tp;
  totals.decisions.fp += decMatch.fp;
  totals.decisions.fn += decMatch.fn;
  for (const p of decMatch.pairs) {
    totals.decisions.statusTotal++;
    if (p.gold.status === p.pred.status) totals.decisions.statusCorrect++;
  }

  totals.actionItems.tp += actMatch.tp;
  totals.actionItems.fp += actMatch.fp;
  totals.actionItems.fn += actMatch.fn;

  totals.unresolved.tp += unresMatch.tp;
  totals.unresolved.fp += unresMatch.fp;
  totals.unresolved.fn += unresMatch.fn;

  for (const p of actMatch.pairs) {
    totals.owners.total++;
    if (ownersMatch(p.gold.owner, p.pred.owner)) totals.owners.match++;
    if (p.gold.owner === null) {
      totals.owners.nullGold++;
      if (!p.pred.owner) totals.owners.nullCorrect++;
    }

    totals.deadlines.total++;
    if (deadlinesMatch(p.gold, p.pred)) totals.deadlines.match++;
    if (!p.gold.deadline && !p.gold.due_date) {
      totals.deadlines.nullGold++;
      if (!p.pred.deadline && !p.pred.due_date) totals.deadlines.nullCorrect++;
    }
  }

  const allExtracted = [...(report.decisions || []), ...(report.actionItems || []), ...(report.unresolvedPoints || [])];
  for (const item of allExtracted) {
    totals.evidence.total++;
    const ids = Array.isArray(item.evidence_segment_ids) ? item.evidence_segment_ids : [];
    if (ids.length > 0 && ids.every(id => validSegIds.has(id))) totals.evidence.valid++;
  }

  const sampleSummary = {
    id: sample.id,
    title: sample.title,
    decisions: prf(decMatch.tp, decMatch.fp, decMatch.fn),
    actionItems: prf(actMatch.tp, actMatch.fp, actMatch.fn),
    unresolved: prf(unresMatch.tp, unresMatch.fp, unresMatch.fn),
    missedTasks: actMatch.unmatchedGold.map(g => g.task),
    extraTasks: actMatch.extraPred.map(p => p.task),
    missedDecisions: decMatch.unmatchedGold.map(g => g.decision),
    ownerMismatches: actMatch.pairs
      .filter(p => !ownersMatch(p.gold.owner, p.pred.owner))
      .map(p => ({ task: p.gold.task, gold: p.gold.owner, pred: p.pred.owner })),
    deadlineMismatches: actMatch.pairs
      .filter(p => !deadlinesMatch(p.gold, p.pred))
      .map(p => ({ task: p.gold.task, gold: p.gold.deadline, pred: p.pred.deadline, goldDue: p.gold.due_date, predDue: p.pred.due_date }))
  };
  perSample.push(sampleSummary);

  console.log(`[${sample.id}] ${sample.title}`);
  console.log(`  Decisions : P=${pct(sampleSummary.decisions.precision)}  R=${pct(sampleSummary.decisions.recall)}  F1=${pct(sampleSummary.decisions.f1)}  (TP=${decMatch.tp} FP=${decMatch.fp} FN=${decMatch.fn})`);
  console.log(`  Tasks     : P=${pct(sampleSummary.actionItems.precision)}  R=${pct(sampleSummary.actionItems.recall)}  F1=${pct(sampleSummary.actionItems.f1)}  (TP=${actMatch.tp} FP=${actMatch.fp} FN=${actMatch.fn})`);
  console.log(`  Unresolved: P=${pct(sampleSummary.unresolved.precision)}  R=${pct(sampleSummary.unresolved.recall)}  F1=${pct(sampleSummary.unresolved.f1)}  (TP=${unresMatch.tp} FP=${unresMatch.fp} FN=${unresMatch.fn})`);
  if (sampleSummary.ownerMismatches.length) console.log(`  Owner mismatches:`, sampleSummary.ownerMismatches);
  if (sampleSummary.deadlineMismatches.length) console.log(`  Deadline mismatches:`, sampleSummary.deadlineMismatches);
  console.log('');
}

const overall = {
  evaluatedAt: new Date().toISOString(),
  model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  sampleCount: dataset.length,
  decisions: prf(totals.decisions.tp, totals.decisions.fp, totals.decisions.fn),
  decisionStatusAccuracy: totals.decisions.statusTotal
    ? Number((totals.decisions.statusCorrect / totals.decisions.statusTotal).toFixed(3))
    : 1,
  actionItems: prf(totals.actionItems.tp, totals.actionItems.fp, totals.actionItems.fn),
  unresolvedPoints: prf(totals.unresolved.tp, totals.unresolved.fp, totals.unresolved.fn),
  ownerAccuracy: totals.owners.total ? Number((totals.owners.match / totals.owners.total).toFixed(3)) : 1,
  ownerNoHallucinationRate: totals.owners.nullGold
    ? Number((totals.owners.nullCorrect / totals.owners.nullGold).toFixed(3))
    : 1,
  deadlineAccuracy: totals.deadlines.total ? Number((totals.deadlines.match / totals.deadlines.total).toFixed(3)) : 1,
  deadlineNoHallucinationRate: totals.deadlines.nullGold
    ? Number((totals.deadlines.nullCorrect / totals.deadlines.nullGold).toFixed(3))
    : 1,
  evidenceCitationRate: totals.evidence.total
    ? Number((totals.evidence.valid / totals.evidence.total).toFixed(3))
    : 1,
  perSample
};

console.log('=== OVERALL MICRO-AVERAGED METRICS ===');
console.log(`Decisions            : P=${pct(overall.decisions.precision)}  R=${pct(overall.decisions.recall)}  F1=${pct(overall.decisions.f1)}  | Status Acc=${pct(overall.decisionStatusAccuracy)}`);
console.log(`Action Items (Tasks) : P=${pct(overall.actionItems.precision)}  R=${pct(overall.actionItems.recall)}  F1=${pct(overall.actionItems.f1)}`);
console.log(`Unresolved Points    : P=${pct(overall.unresolvedPoints.precision)}  R=${pct(overall.unresolvedPoints.recall)}  F1=${pct(overall.unresolvedPoints.f1)}`);
console.log(`Owner Accuracy       : ${pct(overall.ownerAccuracy)} (${totals.owners.match}/${totals.owners.total}) | Missing-Owner Flagged Rate: ${pct(overall.ownerNoHallucinationRate)} (${totals.owners.nullCorrect}/${totals.owners.nullGold})`);
console.log(`Deadline Accuracy    : ${pct(overall.deadlineAccuracy)} (${totals.deadlines.match}/${totals.deadlines.total}) | Missing-Deadline Flagged Rate: ${pct(overall.deadlineNoHallucinationRate)} (${totals.deadlines.nullCorrect}/${totals.deadlines.nullGold})`);
console.log(`Valid Evidence Cites : ${pct(overall.evidenceCitationRate)} (${totals.evidence.valid}/${totals.evidence.total})`);

await fs.writeFile(outputPath, JSON.stringify(overall, null, 2), 'utf8');
console.log(`\nSaved detailed report to ${outputPath}`);
