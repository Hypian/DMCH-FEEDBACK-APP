/**
 * followup-ai.mjs
 * AI-assisted patient dissatisfaction follow-up engine for Dream Medical Center Hospital (DMCH).
 *
 * Capabilities:
 * 1. generateAssigneeBrief() — Analyzes patient feedback (+ optional committee note) and produces
 *    a concise operational brief for the assigned account holder / committee member.
 * 2. analyzeCommitteeResponse() — Analyzes BOTH the patient's feedback and the message/resolution
 *    entered by the committee/account holder, produces a brief for the assigned account holder,
 *    evaluates response quality (empathy, specificity, tone, SMS readiness), and drafts a warm,
 *    GSM-safe follow-up SMS in the patient's survey language (EN / FR / RW).
 */

import { redactPII } from './sentiment-analyzer.mjs';
import { sanitizeGsmText, extractFeedbackSummary } from './services/intouch.js';

const RATE_LABELS = ['Excellent', 'Good', 'Fair', 'Poor', 'Very poor'];
const OVERALL_LABELS = ['Very satisfied', 'Satisfied', 'Neutral', 'Dissatisfied', 'Very dissatisfied'];
const DOCTOR_LISTEN_LABELS = ['Yes', 'Partly', 'No'];
const AREA_LABELS = [
  'Reception desk',
  'Cashier desk',
  'Triage',
  'Consultation',
  'Emergency',
  'Laboratory',
  'Radiology/imaging',
  'Minor surgery',
  'Physiotherapy',
  'Vaccination',
  'Restaurant',
  'None'
];

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Extracts structured, human-readable facts from a feedback submission for AI briefing/analysis.
 * @param {object} feedback
 */
export function summarizeFeedbackRecord(feedback = {}) {
  const answers = (feedback.answers && typeof feedback.answers === 'object') ? feedback.answers : {};
  const department = feedback.department_name || feedback.departmentName || 'Outpatient Department';
  const language = ['en', 'fr', 'rw'].includes(feedback.detected_language || feedback.language)
    ? (feedback.detected_language || feedback.language)
    : 'en';
  const summary = extractFeedbackSummary(answers);

  const issues = [];
  if (answers.q8 === 4 || answers.q8 === '4') issues.push('Overall satisfaction: 1/5 (Very dissatisfied)');
  else if (answers.q8 === 3 || answers.q8 === '3') issues.push('Overall satisfaction: 2/5 (Dissatisfied)');
  else if (answers.q8 === 2 || answers.q8 === '2') issues.push('Overall satisfaction: 3/5 (Neutral)');

  if (answers.q5 === 2 || answers.q5 === '2') issues.push('Doctor did not listen carefully');
  else if (answers.q5 === 1 || answers.q5 === '1') issues.push('Doctor only partly addressed concerns');

  if (answers.q1 >= 3) issues.push(`Reception rated ${RATE_LABELS[Number(answers.q1)] || 'Poor'}`);
  if (answers.q2 >= 3) issues.push(`Cashier rated ${RATE_LABELS[Number(answers.q2)] || 'Poor'}`);
  if (answers.q7 >= 3) issues.push(`Cleanliness rated ${RATE_LABELS[Number(answers.q7)] || 'Poor'}`);

  if (summary.waitTime && ['30-60m', '1-2h', '>2h'].includes(summary.waitTime)) {
    issues.push(`Wait time before doctor: ${summary.waitTime}`);
  }

  const delayAreas = Array.isArray(answers.q4)
    ? answers.q4.map((idx) => AREA_LABELS[Number(idx)]).filter((label) => label && label !== 'None')
    : [];
  if (delayAreas.length > 0) issues.push(`Delays reported at: ${delayAreas.join(', ')}`);

  const unpleasantAreas = Array.isArray(answers.q6)
    ? answers.q6.map((idx) => AREA_LABELS[Number(idx)]).filter((label) => label && label !== 'None')
    : [];
  if (unpleasantAreas.length > 0) issues.push(`Unpleasant experience at: ${unpleasantAreas.join(', ')}`);

  const comment = String(answers.q10 || '').trim();
  const requestedService = String(answers.q9 || '').trim();
  const overallLabel = answers.q8 != null ? (OVERALL_LABELS[Number(answers.q8)] || '') : '';
  const doctorListenLabel = answers.q5 != null ? (DOCTOR_LISTEN_LABELS[Number(answers.q5)] || '') : '';

  if (feedback.urgent && issues.length === 0) {
    issues.push(feedback.urgent_reason || 'Flagged as urgent by sentiment analyzer');
  } else if (issues.length === 0 && feedback.sentiment === 'negative') {
    issues.push(feedback.urgent_reason || 'Negative sentiment detected in patient comments');
  }

  return {
    department,
    language,
    overallLabel,
    doctorListenLabel,
    waitTime: summary.waitTime,
    patientType: summary.patientType,
    visitTime: summary.visitTime,
    delayAreas,
    unpleasantAreas,
    comment,
    requestedService,
    urgent: Boolean(feedback.urgent),
    sentiment: feedback.sentiment || 'negative',
    urgentReason: String(feedback.urgent_reason || '').trim(),
    issues
  };
}

function stripJsonFences(rawText) {
  let cleaned = String(rawText || '').trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return cleaned;
}

async function callGeminiJson(systemInstruction, userPrompt, options = {}) {
  const apiKey = options.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const model = options.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const fetchFn = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 7000;
  const url = `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const redactEnabled = (options.redactBeforeLlm ?? process.env.REDACT_BEFORE_LLM) !== 'false';
  const safePrompt = redactEnabled ? redactPII(userPrompt) : userPrompt;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: safePrompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json'
        }
      })
    });
    if (!response.ok) {
      throw new Error(`Gemini HTTP ${response.status}`);
    }
    const data = await response.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!raw) throw new Error('Empty Gemini response.');
    return JSON.parse(stripJsonFences(raw));
  } finally {
    clearTimeout(timer);
  }
}

function buildFallbackBrief(facts, assigneeName, committeeMessage = '') {
  const who = assigneeName ? `For ${assigneeName}: ` : '';
  const leadIssues = facts.issues.slice(0, 3);
  const issuePart = leadIssues.length
    ? leadIssues.join('; ')
    : `Patient reported dissatisfaction in ${facts.department}`;
  const commentSnippet = facts.comment
    ? ` Patient wrote: "${facts.comment.slice(0, 140)}${facts.comment.length > 140 ? '...' : ''}".`
    : '';
  const committeeSnippet = committeeMessage
    ? ` Committee note: "${committeeMessage.trim().slice(0, 140)}${committeeMessage.trim().length > 140 ? '...' : ''}".`
    : '';

  const brief = `${who}${facts.urgent ? 'URGENT case in ' : 'Dissatisfaction case in '}${facts.department} — ${issuePart}.${commentSnippet}${committeeSnippet}`.trim();

  let recommendedAction = `Review the ${facts.department} service record with the team, record the corrective action taken, and send a courteous follow-up SMS in ${facts.language.toUpperCase()}.`;
  if (facts.urgent) {
    recommendedAction = `Escalate immediately with ${facts.department} clinical lead, document corrective steps, and reassure the patient via follow-up SMS.`;
  } else if (facts.delayAreas.length > 0 || ['1-2h', '>2h'].includes(facts.waitTime)) {
    recommendedAction = `Address queue/waiting bottleneck (${facts.delayAreas.join(', ') || facts.waitTime}) with ${facts.department} shift lead and share improvement steps with the patient.`;
  }

  return {
    brief,
    keyIssues: facts.issues.length ? facts.issues.slice(0, 4) : [`Dissatisfaction flagged in ${facts.department}`],
    recommendedAction,
    patientLanguage: facts.language,
    source: 'fallback'
  };
}

/**
 * Generates a short operational brief for the assigned account holder summarizing
 * the patient's feedback and any committee message entered so far.
 */
export async function generateAssigneeBrief(feedback = {}, options = {}) {
  const facts = summarizeFeedbackRecord(feedback);
  const assigneeName = String(options.assigneeName || feedback.assigned_to_name || '').trim();
  const committeeMessage = String(options.committeeMessage || feedback.committee_notes || '').trim();
  const fallback = buildFallbackBrief(facts, assigneeName, committeeMessage);

  const apiKey = options.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) return fallback;

  const systemInstruction = `You are a concise hospital quality-assurance assistant for Dream Medical Center Hospital (DMCH) in Kigali, Rwanda.
Analyze the patient feedback and any committee message entered, and produce a very brief actionable summary for the assigned hospital account holder.
Return STRICT JSON only:
{
  "brief": "2-3 short plain sentences summarizing the issue (and committee progress if entered) for the assigned account holder",
  "key_issues": ["short bullet 1", "short bullet 2"],
  "recommended_action": "1 short concrete next step for the assigned account holder"
}`;

  const prompt = JSON.stringify({
    assigned_account_holder: assigneeName || 'Assigned Staff',
    department: facts.department,
    patient_language: facts.language,
    urgent: facts.urgent,
    sentiment: facts.sentiment,
    overall_rating: facts.overallLabel,
    wait_time: facts.waitTime,
    detected_issues: facts.issues,
    patient_comment: facts.comment,
    requested_service: facts.requestedService,
    committee_message_entered: committeeMessage
  });

  try {
    const parsed = await callGeminiJson(systemInstruction, prompt, options);
    if (parsed && typeof parsed.brief === 'string' && parsed.brief.trim()) {
      return {
        brief: parsed.brief.trim(),
        keyIssues: Array.isArray(parsed.key_issues) && parsed.key_issues.length
          ? parsed.key_issues.map((item) => String(item).trim()).filter(Boolean).slice(0, 5)
          : fallback.keyIssues,
        recommendedAction: typeof parsed.recommended_action === 'string' && parsed.recommended_action.trim()
          ? parsed.recommended_action.trim()
          : fallback.recommendedAction,
        patientLanguage: facts.language,
        source: 'llm'
      };
    }
  } catch (err) {
    console.warn('[FOLLOWUP AI BRIEF FALLBACK]', err.message);
  }
  return fallback;
}

function buildFallbackPatientSms(facts, committeeMessage) {
  const cleanMsg = sanitizeGsmText(committeeMessage).replace(/\s+/g, ' ').trim();
  const shortResolution = cleanMsg.length > 170 ? `${cleanMsg.slice(0, 167).trim()}...` : cleanMsg;
  const dept = sanitizeGsmText(facts.department);

  if (facts.language === 'fr') {
    const body = shortResolution
      ? `DMC Hospital: Merci pour votre avis concernant ${dept}. Notre comite en a discute: ${shortResolution} N'hesitez pas a nous recontacter si besoin.`
      : `DMC Hospital: Merci pour votre avis concernant ${dept}. Notre equipe en a discute et agit pour ameliorer nos soins. Merci pour votre confiance.`;
    return sanitizeGsmText(body).slice(0, 320);
  }
  if (facts.language === 'rw') {
    const body = shortResolution
      ? `DMC Hospital: Murakoze ku gitekerezo cyanyu kuri ${dept}. Komite yacu yakiganiriyeho: ${shortResolution} Murakaza neza kutubwira niba hari ikindi mwifuza.`
      : `DMC Hospital: Murakoze ku gitekerezo cyanyu kuri ${dept}. Ikipe yacu yakiganiriyeho kandi irimo kunoza serivisi. Murakoze kutugirira icyizere.`;
    return sanitizeGsmText(body).slice(0, 320);
  }
  const body = shortResolution
    ? `DMC Hospital: Thank you for your feedback on ${dept}. Our care committee discussed your concern: ${shortResolution} Please reply or visit us if you need further support.`
    : `DMC Hospital: Thank you for your feedback on ${dept}. Our care committee has reviewed your concern and is taking steps to improve. Thank you for helping us serve you better.`;
  return sanitizeGsmText(body).slice(0, 320);
}

function buildFallbackResponseAnalysis(facts, committeeMessage, assigneeName) {
  const trimmed = String(committeeMessage || '').trim();
  const lower = trimmed.toLowerCase();
  const strengths = [];
  const suggestions = [];
  let score = 55;

  if (trimmed.length >= 25) {
    score += 12;
    strengths.push('Provides clear explanation of the discussion outcome.');
  } else {
    suggestions.push('Add a brief sentence explaining what action the committee took to resolve the issue.');
  }

  const hasEmpathy = /\b(sorry|apolog|thank|appreciate|regret|understand|concern|merci|desole|excus|murakoze|tubabajwe|ihangane|kwihangana)\b/i.test(lower);
  if (hasEmpathy) {
    score += 14;
    strengths.push('Acknowledges the patient empathetically and respectfully.');
  } else {
    suggestions.push('Include a brief apology or thank-you acknowledging the patient experience.');
  }

  const hasAction = /\b(discuss|review|improv|fix|action|train|staff|team|resolve|follow|schedule|adjust|address|check|kunoza|gukemura|twaganiriye|twakosoye|ameliore|equipe|mesure|suivi)\b/i.test(lower);
  if (hasAction) {
    score += 14;
    strengths.push('Communicates concrete corrective action or follow-up.');
  } else {
    suggestions.push('Mention the concrete step taken or planned so the patient knows their feedback mattered.');
  }

  const hasHarshTone = /\b(fault|blam|lie|lying|wrong|shut up|stupid|not our problem)\b/i.test(lower);
  if (hasHarshTone) {
    score -= 35;
    suggestions.push('Avoid defensive or blaming language; keep the tone calm, empathetic, and solution-focused.');
  }

  if (trimmed.length > 320) {
    score -= 5;
    suggestions.push('Message is long for SMS — the drafted patient SMS below condenses it cleanly.');
  }

  score = Math.max(20, Math.min(98, score));
  const verdict = score >= 70 && !hasHarshTone ? 'ready' : 'needs_improvement';
  const briefObj = buildFallbackBrief(facts, assigneeName, trimmed);
  const draftSms = buildFallbackPatientSms(facts, trimmed);

  const summary = verdict === 'ready'
    ? 'Committee response is empathetic, clear, and ready to send to the patient via SMS.'
    : 'Committee response was condensed into a patient-friendly SMS, though adding a clear apology or specific corrective step will strengthen it.';

  return {
    briefForAssignee: briefObj.brief,
    keyIssues: briefObj.keyIssues,
    recommendedAction: briefObj.recommendedAction,
    verdict,
    score,
    summary,
    strengths: strengths.length ? strengths : ['Captures committee follow-up intent.'],
    suggestions,
    draftSms,
    language: facts.language,
    source: 'fallback'
  };
}

/**
 * Analyzes BOTH the patient's feedback and the message/resolution entered by the account holder / committee.
 * Returns a brief for the assigned account holder, an analysis of the committee response,
 * and a patient-ready GSM-safe follow-up SMS draft in the patient's survey language.
 */
export async function analyzeCommitteeResponse(feedback = {}, options = {}) {
  const facts = summarizeFeedbackRecord(feedback);
  const committeeMessage = String(options.committeeMessage || feedback.committee_notes || '').trim();
  const assigneeName = String(options.assigneeName || feedback.assigned_to_name || '').trim();

  if (!committeeMessage) {
    throw new Error('Please enter the committee discussion outcome or response message before analyzing.');
  }

  const fallback = buildFallbackResponseAnalysis(facts, committeeMessage, assigneeName);
  const apiKey = options.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) return fallback;

  const langLabel = facts.language === 'fr' ? 'French' : facts.language === 'rw' ? 'Kinyarwanda' : 'English';

  const systemInstruction = `You are a hospital patient-relations AI advisor for Dream Medical Center Hospital (DMCH) in Kigali, Rwanda.
You are given:
1. A dissatisfied patient's survey feedback.
2. The discussion message / resolution entered by the hospital committee or assigned account holder.

Perform ALL THREE tasks and return STRICT JSON only (no markdown):
{
  "brief_for_assignee": "1-2 ultra-brief sentences in English summarizing the patient's issue AND what was decided for the assigned account holder",
  "verdict": "ready" | "needs_improvement",
  "score": 0-100,
  "summary": "1 concise sentence evaluating whether the committee message is empathetic, clear, and addresses the patient's issue",
  "strengths": ["short strength 1"],
  "suggestions": ["short suggestion if any, empty array if already strong"],
  "draft_sms": "Warm, polite, concise patient follow-up SMS (max 300 characters) written in ${langLabel}. Must start with 'DMC Hospital:', acknowledge the patient's feedback on their visited department, summarize the resolution briefly, invite further follow-up if needed, and use plain ASCII/GSM characters only (no brackets [], braces {}, or pipes |)."
}`;

  const prompt = JSON.stringify({
    assigned_account_holder: assigneeName || 'Assigned Staff',
    department: facts.department,
    patient_language: facts.language,
    urgent: facts.urgent,
    sentiment: facts.sentiment,
    overall_rating: facts.overallLabel,
    wait_time: facts.waitTime,
    detected_issues: facts.issues,
    patient_comment: facts.comment,
    requested_service: facts.requestedService,
    committee_message_entered: committeeMessage
  });

  try {
    const parsed = await callGeminiJson(systemInstruction, prompt, options);
    if (parsed && typeof parsed.draft_sms === 'string' && parsed.draft_sms.trim()) {
      const verdict = parsed.verdict === 'needs_improvement' ? 'needs_improvement' : 'ready';
      const numScore = Number(parsed.score);
      const score = Number.isFinite(numScore) ? Math.max(0, Math.min(100, Math.round(numScore))) : fallback.score;
      return {
        briefForAssignee: typeof parsed.brief_for_assignee === 'string' && parsed.brief_for_assignee.trim()
          ? parsed.brief_for_assignee.trim()
          : fallback.briefForAssignee,
        keyIssues: fallback.keyIssues,
        recommendedAction: fallback.recommendedAction,
        verdict,
        score,
        summary: typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim()
          : fallback.summary,
        strengths: Array.isArray(parsed.strengths) && parsed.strengths.length
          ? parsed.strengths.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
          : fallback.strengths,
        suggestions: Array.isArray(parsed.suggestions)
          ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
          : fallback.suggestions,
        draftSms: sanitizeGsmText(parsed.draft_sms).slice(0, 320),
        language: facts.language,
        source: 'llm'
      };
    }
  } catch (err) {
    console.warn('[FOLLOWUP AI RESPONSE ANALYSIS FALLBACK]', err.message);
  }
  return fallback;
}
