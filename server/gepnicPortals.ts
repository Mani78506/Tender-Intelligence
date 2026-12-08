/**
 * NIC GePNIC portals running the new interface (Vue app + `nggepnic_home_service` JSON API).
 * Their tender lists are CAPTCHA-protected, so they are collected through an assisted session
 * (a person types the CAPTCHA once; see gepnicAssisted.ts). Detail pages need the same session,
 * so the client-facing link is the portal's Active Tenders page + the Tender ID.
 */
import type { Jurisdiction } from '../src/types/tender.ts';

export interface GepnicPortal {
  code: string;
  name: string;
  base: string;
  jurisdiction: Extract<Jurisdiction, 'CENTRAL' | 'STATE'>;
  /** State name, or "India" for central portals. */
  state: string;
  hint: string;
  /** Old-interface NIC portals currently showing NIC's "emergency maintenance" notice. */
  maintenance?: boolean;
}

export const GEPNIC_PORTALS: GepnicPortal[] = [
  { code: 'CPPP', name: 'CPPP — Central Public Procurement', base: 'https://eprocure.gov.in', jurisdiction: 'CENTRAL', state: 'India', hint: 'Central ministries, departments, BARC / DAE' },
  { code: 'ETENDERS', name: 'eTenders — Central PSUs', base: 'https://etenders.gov.in', jurisdiction: 'CENTRAL', state: 'India', hint: 'Central PSUs, public-sector banks, autonomous bodies' },
  { code: 'TN', name: 'Tamil Nadu eProcurement', base: 'https://tntenders.gov.in', jurisdiction: 'STATE', state: 'Tamil Nadu', hint: 'tntenders.gov.in' },
  { code: 'KL', name: 'Kerala eTenders', base: 'https://etenders.kerala.gov.in', jurisdiction: 'STATE', state: 'Kerala', hint: 'etenders.kerala.gov.in' },
  { code: 'UP', name: 'Uttar Pradesh eTender', base: 'https://etender.up.nic.in', jurisdiction: 'STATE', state: 'Uttar Pradesh', hint: 'etender.up.nic.in' },
  { code: 'WB', name: 'West Bengal eTenders', base: 'https://wbtenders.gov.in', jurisdiction: 'STATE', state: 'West Bengal', hint: 'wbtenders.gov.in' },
  { code: 'PB', name: 'Punjab eProcurement', base: 'https://eproc.punjab.gov.in', jurisdiction: 'STATE', state: 'Punjab', hint: 'eproc.punjab.gov.in' },
  { code: 'JK', name: 'Jammu & Kashmir eTenders', base: 'https://jktenders.gov.in', jurisdiction: 'STATE', state: 'Jammu & Kashmir', hint: 'jktenders.gov.in' },
  { code: 'UK', name: 'Uttarakhand eTenders', base: 'https://uktenders.gov.in', jurisdiction: 'STATE', state: 'Uttarakhand', hint: 'uktenders.gov.in' },
  { code: 'GA', name: 'Goa eProcurement', base: 'https://eprocure.goa.gov.in', jurisdiction: 'STATE', state: 'Goa', hint: 'eprocure.goa.gov.in' },
  { code: 'AS', name: 'Assam eTenders', base: 'https://assamtenders.gov.in', jurisdiction: 'STATE', state: 'Assam', hint: 'assamtenders.gov.in' },
  // Old-interface NIC portals that are under "emergency maintenance" (being moved to the new interface).
  // Listed so they can be synced the same way as soon as they come back.
  { code: 'OD', name: 'Odisha eTenders', base: 'https://tendersodisha.gov.in', jurisdiction: 'STATE', state: 'Odisha', hint: 'tendersodisha.gov.in', maintenance: true },
  { code: 'RJ', name: 'Rajasthan eProcurement', base: 'https://eproc.rajasthan.gov.in', jurisdiction: 'STATE', state: 'Rajasthan', hint: 'eproc.rajasthan.gov.in', maintenance: true },
  { code: 'JH', name: 'Jharkhand eTenders', base: 'https://jharkhandtenders.gov.in', jurisdiction: 'STATE', state: 'Jharkhand', hint: 'jharkhandtenders.gov.in', maintenance: true },
  { code: 'DL', name: 'Delhi Govt eProcurement', base: 'https://govtprocurement.delhi.gov.in', jurisdiction: 'STATE', state: 'Delhi', hint: 'govtprocurement.delhi.gov.in', maintenance: true },
  { code: 'MP', name: 'Madhya Pradesh eTenders', base: 'https://mptenders.gov.in', jurisdiction: 'STATE', state: 'Madhya Pradesh', hint: 'mptenders.gov.in', maintenance: true },
  { code: 'TR', name: 'Tripura eTenders', base: 'https://tripuratenders.gov.in', jurisdiction: 'STATE', state: 'Tripura', hint: 'tripuratenders.gov.in', maintenance: true },
  { code: 'AR', name: 'Arunachal eTenders', base: 'https://arunachaltenders.gov.in', jurisdiction: 'STATE', state: 'Arunachal Pradesh', hint: 'arunachaltenders.gov.in', maintenance: true },
];

export const gepnicPortal = (code: string) => GEPNIC_PORTALS.find((p) => p.code === code.toUpperCase());

/** Where a client opens the tender: the portal's Active Tenders page (search by Tender ID there). */
export const activeTendersUrl = (p: GepnicPortal) => `${p.base}/#/ActiveTenders`;
