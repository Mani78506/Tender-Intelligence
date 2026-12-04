import { GoogleGenAI, Type } from '@google/genai';
import type { Tender, TenderAIAnalysis } from '../src/types/tender.ts';
import { PCMR_PROFILE } from './data/tenders.ts';

const MODEL_NAME = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim() === '' || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function analyzeTenderWithGemini(tender: Tender): Promise<TenderAIAnalysis> {
  const ai = getGeminiClient();

  const emdLakhs = Number((tender.estimatedValueCr * 100 * 0.015).toFixed(2));
  const pbgLakhs = Number((tender.estimatedValueCr * 100 * 0.05).toFixed(2));

  const prompt = `You are a Principal Bid Advisor & Infrastructure Tender Analyst advising ${PCMR_PROFILE.companyName} (CIN: ${PCMR_PROFILE.cin}).

TARGET COMPANY PROFILE:
- Headquarters: ${PCMR_PROFILE.hq}
- Regional Execution Hub: ${PCMR_PROFILE.regionalHub}
- Annual Turnover: ₹${PCMR_PROFILE.annualTurnoverCr} Crore
- NIC Code: ${PCMR_PROFILE.nicCode} (Building Completion & Commercial Interiors)
- Core Engineering Domains: Underground Drainage (UGD), Water Treatment Plants (WTP), Sewerage Treatment Plants (STP), Summer Storage Tanks, Elevated Service Reservoirs (ELSR), RCC Storm Water Drains, Flood Banks, Road Crash Barriers, Port Civil Works, Commercial Building Construction & Turnkey Interiors.
- Financial Pre-Qualification Band:
  * ₹0.50 Cr – ₹25.00 Cr: DIRECT ELIGIBLE (Fits ₹28.1 Cr turnover PQ criteria)
  * ₹25.01 Cr – ₹60.00 Cr: JV RECOMMENDED (Requires Joint Venture partner)
  * Above ₹60.00 Cr: OUT OF TURNOVER RANGE

TENDER TO EVALUATE:
- Tender ID: ${tender.tenderNumber}
- Title: ${tender.title}
- Contracting Authority: ${tender.authority} (${tender.authorityShort})
- Jurisdiction / Portal: ${tender.jurisdiction} (${tender.portalName} — ${tender.portalDomain})
- State & District: ${tender.locationState} — ${tender.district}
- Category: ${tender.category}
- Estimated Value: ₹${tender.estimatedValueCr.toFixed(2)} Crore (Baseline EMD @1.5% = ₹${emdLakhs} Lakhs, PBG @5% = ₹${pbgLakhs} Lakhs)
- Current Turnover Tier: ${tender.eligibility}
- Completion Period: ${tender.completionPeriodMonths} Months
- Bid System: ${tender.bidSystem}
- Scope Summary: ${tender.scopeSummary}
- Listed Key Materials: ${tender.keyMaterials.join(', ')}

Produce a precise, executive-ready JSON pre-bid evaluation containing:
1. stateAndTechnicalFitScore (integer 0-100) tailored to PCMR's turnover, geography (${tender.locationState}/${tender.district}), and domain credentials.
2. fitVerdict (concise 4-8 word executive verdict, e.g. "Strong Direct Bid — Hyderabad Core Domain").
3. executiveSummary (2-3 concrete sentences referencing PCMR's ₹28.1 Cr turnover, proximity to ${tender.district}, and exact authority rules).
4. qualificationReasons (3-4 crisp bullet points on technical PQ, financial turnover fit or JV structure, and regional mobilization advantage).
5. financialSummary:
   - emdPercent: 1.5
   - emdAmountLakhs: ${emdLakhs}
   - pbgPercent: 5
   - pbgAmountLakhs: ${pbgLakhs}
   - asdRuleHeadline: Short headline on Additional Security Deposit (ASD) rules for ${tender.jurisdiction === 'TS' ? 'Telangana eProcurement (TS G.O.)' : tender.jurisdiction === 'AP' ? 'Andhra Pradesh eProcurement (AP G.O.)' : 'Central PSU / CPWD / BARC / MES'}.
   - asdRuleDetails: Explain exact ASD deposit trigger if PCMR quotes >10% below estimate in TS/AP (or Central abnormally low bid security rules for Central PSUs in TS/AP) and how it impacts working capital.
6. bulkMaterials: 4 to 5 realistic ISI/BIS bulk materials with specification, realistic estimatedQuantity for a ₹${tender.estimatedValueCr.toFixed(2)} Cr project, and Indian Standard code (e.g. IS 269, IS 1786, IS 458, IS 8329, IS 456, IRC 119).
7. siteAndApprovalChecklist: 4 to 5 state- and authority-specific pre-bid and execution approvals (specifically naming ${tender.authorityShort} / ${tender.district} / ${tender.locationState} requirements such as HMDA/GHMC utility shifting, HMWSSB hydraulic testing, GVMC/VPA port security & coastal curing, BARC Class-A clearance, TS/AP GST & Class-I Contractor Registration).
8. bidStrategyRecommendation: Concrete 2-sentence commercial bidding advice including quote margin discipline and JV/consortium guidance if above ₹25 Cr.`;

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction:
        'You are a senior Indian civil infrastructure tender estimator and procurement specialist for Telangana, Andhra Pradesh, and Central PSU tenders. Respond strictly in structured JSON matching the provided schema. Use accurate Indian engineering standards (IS/IRC codes) and INR Crore/Lakh figures.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          stateAndTechnicalFitScore: { type: Type.INTEGER },
          fitVerdict: { type: Type.STRING },
          executiveSummary: { type: Type.STRING },
          qualificationReasons: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          financialSummary: {
            type: Type.OBJECT,
            properties: {
              emdPercent: { type: Type.NUMBER },
              emdAmountLakhs: { type: Type.NUMBER },
              pbgPercent: { type: Type.NUMBER },
              pbgAmountLakhs: { type: Type.NUMBER },
              asdRuleHeadline: { type: Type.STRING },
              asdRuleDetails: { type: Type.STRING },
            },
            required: [
              'emdPercent',
              'emdAmountLakhs',
              'pbgPercent',
              'pbgAmountLakhs',
              'asdRuleHeadline',
              'asdRuleDetails',
            ],
          },
          bulkMaterials: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                material: { type: Type.STRING },
                specification: { type: Type.STRING },
                estimatedQuantity: { type: Type.STRING },
                standardCode: { type: Type.STRING },
              },
              required: ['material', 'specification', 'estimatedQuantity', 'standardCode'],
            },
          },
          siteAndApprovalChecklist: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                item: { type: Type.STRING },
                authority: { type: Type.STRING },
                priority: { type: Type.STRING },
              },
              required: ['item', 'authority', 'priority'],
            },
          },
          bidStrategyRecommendation: { type: Type.STRING },
        },
        required: [
          'stateAndTechnicalFitScore',
          'fitVerdict',
          'executiveSummary',
          'qualificationReasons',
          'financialSummary',
          'bulkMaterials',
          'siteAndApprovalChecklist',
          'bidStrategyRecommendation',
        ],
      },
    },
  });

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('EMPTY_GEMINI_RESPONSE');
  }

  const parsed = JSON.parse(rawText) as Omit<TenderAIAnalysis, 'tenderId' | 'analyzedAt' | 'modelUsed'>;

  const normalizedChecklist = (parsed.siteAndApprovalChecklist ?? []).map((entry) => ({
    item: entry.item,
    authority: entry.authority,
    priority:
      entry.priority === 'Mandatory' || entry.priority === 'Pre-Bid' || entry.priority === 'Execution'
        ? entry.priority
        : ('Mandatory' as const),
  }));

  return {
    tenderId: tender.id,
    analyzedAt: new Date().toISOString(),
    modelUsed: 'Gemini 4 Flash',
    stateAndTechnicalFitScore: Math.max(
      0,
      Math.min(100, Math.round(parsed.stateAndTechnicalFitScore ?? tender.matchScore))
    ),
    fitVerdict: parsed.fitVerdict,
    executiveSummary: parsed.executiveSummary,
    qualificationReasons: parsed.qualificationReasons ?? [],
    financialSummary: {
      emdPercent: 1.5,
      emdAmountLakhs: emdLakhs,
      pbgPercent: 5,
      pbgAmountLakhs: pbgLakhs,
      asdRuleHeadline: parsed.financialSummary?.asdRuleHeadline ?? 'State ASD Rule (>10% Below Estimate)',
      asdRuleDetails: parsed.financialSummary?.asdRuleDetails ?? '',
    },
    bulkMaterials: parsed.bulkMaterials ?? [],
    siteAndApprovalChecklist: normalizedChecklist,
    bidStrategyRecommendation: parsed.bidStrategyRecommendation,
  };
}
